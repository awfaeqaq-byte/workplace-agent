import {execFile, spawn, type ChildProcessWithoutNullStreams} from 'node:child_process'
import {createHmac, randomBytes, randomUUID} from 'node:crypto'
import {promisify} from 'node:util'
import {setTimeout as wait} from 'node:timers/promises'
import type {FastifyInstance, FastifyRequest, FastifyReply} from 'fastify'
import {z} from 'zod'
import {hasTranscript,type RoomView} from '../../shared/meeting-room.ts'
import type {TranscriptLine} from '../../shared/meeting-minutes.ts'
import {fail} from '../store.ts'
import {sensitive} from '../chat/content.ts'
import {speechStatus, transcribeSpeech} from './speech.ts'
import {verifyMacBuild, macHelper} from '../../scripts/meeting-mac.mjs'
import {canReadSpeaker,MacFrames,parseTargets,type MeetingTarget} from './mac-audio-stream.ts'
import {TencentSpeakers} from './tencent-speaker.ts'

const endpoint='/v1/chat/meeting-mac-audio'
const base={id:z.uuid(),lease:z.uuid()}
const command=z.union([
  z.strictObject({id:base.id,op:z.literal('list')}),
  z.strictObject({...base,op:z.literal('start'),choice:z.uuid(),consent:z.literal(true),speakerHints:z.boolean().optional()}),
  z.strictObject({...base,op:z.enum(['cancel','finish','pulse'])})
])
type Current=(req:FastifyRequest,id:string)=>Promise<RoomView>
type Write=(req:FastifyRequest,id:string,eventId:string,line:TranscriptLine,signal:AbortSignal)=>Promise<void>
export type MacAudioDriver={
  status?:typeof speechStatus
  list:()=>Promise<MeetingTarget[]>
  start:(target:MeetingTarget,speakerHints:boolean)=>ChildProcessWithoutNullStreams
  transcribe:typeof transcribeSpeech
  tickMs:number
  leaseMs:number
}
const run=promisify(execFile)
const native:MacAudioDriver={
  async list(){
    if(process.platform!=='darwin')fail(422,'应用听会需要 macOS 14.2 或更新版本。')
    const speech=speechStatus()
    if(!speech.ready)fail(424,speech.detail)
    try{
      await verifyMacBuild()
      const out=await run(macHelper,['--list'],{timeout:6000,maxBuffer:16384,env:{}})
      return parseTargets(out.stdout)
    }catch{fail(424,'请在本机项目目录运行 node scripts/meeting-mac.mjs install，然后重新查看应用。')}
  },
  start:(target,hints)=>spawn(macHelper,['--listen',target.bundle,String(target.pid),String(target.launch),
    ...hints?['--tencent-speakers']:[]],{stdio:'pipe',env:{}}),
  transcribe:transcribeSpeech, tickMs:2000, leaseMs:15000
}
const messages:Record<string,string>={
  denied:'没有获得系统音频许可。请核对 macOS 的系统音频录制设置，或改用导入录音。',
  cancelled:'已取消，未继续采集。',
  changed:'会议应用、进程或音频设备已变化。已停止，请重新选择应用。',
  silent:'没有收到该应用的声音。请检查系统音频权限，等会议有声音时再重新选择。',
  paused:'已暂停并释放应用音频。继续听会需重新确认。',
  failed:'应用音频中断，已停止。请核对最后一段。',
  busy:'待转写片段过多，已停止。请核对最后一段。',
  expired:'页面或本场授权已失效，已停止。',
  restricted:'此段含受限内容，已停止。请改为手动核对。',
  stopping:'收尾超时，已停止。请核对最后一段。'
}

type Session={id:string;lease:string;cancel:()=>Promise<void>;finish:()=>Promise<boolean>;pulse:()=>void}
type Choice={target:MeetingTarget;until:number}

// The signed app is a fixed local executable. There is no HTTP option for an
// executable path, an arbitrary PID, an empty process list or global capture.
export function registerMacAudio(app:FastifyInstance,current:Current,write:Write,driver:MacAudioDriver=native){
  const choices=new Map<string,Map<string,Choice>>()
  const instanceKey=randomBytes(32)
  let active:Session|undefined
  let closing=false

  async function stop(id:string){
    choices.delete(id)
    if(active?.id===id)await active.cancel()
  }
  app.addHook('preClose',async()=>{
    closing=true
    choices.clear()
    await active?.cancel()
  })

  const validate=async(req:FastifyRequest,id:string)=>{
    const room=await current(req,id)
    if(closing||room.id!==id||room.state!=='listening'||!hasTranscript(room)||!(Date.parse(room.expires)>Date.now()))
      fail(409,'本场听会许可已失效。')
    return room
  }

  app.post(endpoint,{bodyLimit:1024},async(req,reply)=>{
    const host=req.headers.host
    if(process.env.NEXUS_PUBLIC_ORIGIN || !host || !/^(?:127\.0\.0\.1|localhost):[0-9]{1,5}$/.test(host)
        || req.headers.origin!=='http://'+host || req.headers['sec-fetch-site']==='cross-site')
      fail(403,'只允许已配对的本机工作区操作。')
    const input=command.safeParse(req.body)
    if(!input.success)fail(422,'请明确选择会议应用并确认本次授权。')
    const cmd=input.data
    const room=await validate(req,cmd.id)
    if(cmd.op==='list'){
      if(active)fail(409,'已有应用在听会。请在原页面停止后再切换。')
      const targets=await driver.list()
      await validate(req,cmd.id)
      const options=new Map<string,Choice>()
      const apps=targets.map(target=>{
        const choice=randomUUID()
        options.set(choice,{target,until:Date.now()+60000})
        // Resume may reuse the selection only for this exact process in this
        // room. The stable marker is not accepted as a start credential.
        const instance=createHmac('sha256',instanceKey).update(JSON.stringify([
          cmd.id,target.bundle,target.pid,target.launch
        ])).digest('hex')
        return {choice,instance,name:target.name,pid:target.pid,...canReadSpeaker(target)?{speakerHints:true}:{}}
      })
      choices.set(cmd.id,options)
      return {apps}
    }
    if(cmd.op!=='start'){
      const session=active
      if(!session||session.id!==cmd.id||session.lease!==cmd.lease)fail(409,'本次采集已停止。')
      if(cmd.op==='finish')return {finished:await session.finish()}
      if(cmd.op==='pulse')session.pulse()
      else await session.cancel()
      return {ok:true}
    }
    if(active)fail(409,'已有应用在听会。请先停止采集。')
    const chosen=choices.get(cmd.id)?.get(cmd.choice)
    choices.delete(cmd.id)
    if(!chosen||Date.now()>=chosen.until)fail(409,'应用选择已失效，请重新查看。')
    if(cmd.speakerHints&&!canReadSpeaker(chosen.target))fail(422,'仅腾讯会议支持读取当前发言人。')
    // Re-check PID, launch time and signature right before creating a tap.
    const fresh=(await driver.list()).find(t=>t.pid===chosen.target.pid&&t.bundle===chosen.target.bundle&&t.launch===chosen.target.launch)
    if(!fresh)fail(409,messages.changed)
    await validate(req,cmd.id)
    if(active||closing||reply.raw.destroyed)fail(409,'本次选择已失效。')
    // The native confirmation names the scope. Respect an explicit audio-only client.
    const speakerHints=canReadSpeaker(fresh)&&cmd.speakerHints!==false
    active=listen(req,reply,room,cmd.lease,fresh,speakerHints,driver,validate,write,session=>{
      if(active===session)active=undefined
    })
    return reply
  })
  return Object.assign(stop,{active:(id:string)=>active?.id===id})
}

function listen(req:FastifyRequest,reply:FastifyReply,room:RoomView,lease:string,target:MeetingTarget,hints:boolean,
  driver:MacAudioDriver,validate:Current,write:Write,release:(session:Session)=>void):Session {
  const id=room.id
  const child=driver.start(target,hints)
  const speakers=hints?new TencentSpeakers():undefined
  const abort=new AbortController()
  let permit:'waiting'|'checking'|'granted'='waiting'
  let live=false,finishing=false,ended=false,checking=false
  let labeled=0
  let lastPulse=Date.now(), verified=Date.now(), started=0, count=0, pending=0
  const opened=Date.now()
  let queue=Promise.resolve()
  let tailTimer:NodeJS.Timeout|undefined
  let done!:(ok:boolean)=>void
  const completed=new Promise<boolean>(resolve=>{done=resolve})
  const res=reply.raw
  reply.hijack()
  for(const [key,val] of Object.entries(reply.getHeaders()))if(val!==undefined)res.setHeader(key,val)
  res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store, private',
    'X-Accel-Buffering':'no','X-Content-Type-Options':'nosniff'})
  const emit=(state:string,detail='')=>{
    if(!res.destroyed&&!res.writableEnded)res.write(JSON.stringify({state,count,detail,labeled:speakers?labeled:undefined})+'\n')
  }
  const frames=new MacFrames((pcm,offset,from,until)=>{
    if(ended||pending>=8){pcm.fill(0);end('busy');return}
    const speaker=speakers?.match(from,until)
    pending++
    queue=queue.then(async()=>{
      if(ended)return
      const text=(await driver.transcribe(pcm,abort.signal)).trim().replace(/[\r\n]+/g,' ')
      if(ended||!text)return
      if(text.length>1600||sensitive(text)){end('restricted');return}
      // The last utterance can beat the next heartbeat. Both revalidation
      // and the append itself may observe a revoked meeting first.
      try{
        await validate(req,id)
        if(ended)return
        const at=Math.max(0,Math.min(14400000,started-Date.parse(room.started)+offset))
        await write(req,id,randomUUID(),{source:'mac',at,text,...speaker?{speaker}:{}},abort.signal)
      }catch(error){
        const status=(error as {statusCode?:number}|null)?.statusCode
        end(status&&[401,403,404,409,410].includes(status)?'expired':'failed')
        return
      }
      if(!ended){
        count++
        if(speaker)labeled++
        emit('heard')
      }
    }).catch(()=>end('failed')).finally(()=>{pending--;pcm.fill(0)})
  })
  const kill=()=>{if(child.exitCode===null&&child.signalCode===null&&!child.killed)child.kill('SIGKILL')}
  process.once('exit',kill)
  const closed=new Promise<void>(resolve=>child.once('close',()=>resolve()))
  function end(reason?:string) {
    if(ended)return
    ended=true
    abort.abort()
    frames.cancel()
    speakers?.clear()
    clearInterval(timer)
    clearTimeout(tailTimer)
    kill()
    process.off('exit',kill)
    emit(reason?'stopped':'finished',reason?messages[reason]||messages.failed:'')
    if(!res.destroyed&&!res.writableEnded)res.end()
    release(session)
    done(!reason)
  }
  const session:Session={
    id,lease,pulse:()=>{lastPulse=Date.now()},
    async cancel(){end('cancelled');await Promise.race([closed,wait(1500,undefined,{ref:false})])},
    async finish(){
      if(!live){await session.cancel();return true}
      if(!finishing&&!ended){
        finishing=true
        tailTimer=setTimeout(()=>end('stopping'),20000)
        child.stdin.write('finish\n')
      }
      return completed
    }
  }
  const timer=setInterval(()=>{
    if(ended)return
    const now=Date.now()
    if(now-lastPulse>driver.leaseMs||now-verified>driver.leaseMs||now>=Date.parse(room.expires)||(!live&&now-opened>90000)){
      end('expired');return
    }
    if(checking)return
    checking=true
    void validate(req,id).then(()=>{
      if(ended)return
      verified=Date.now()
      if(!finishing)child.stdin.write('alive\n')
      emit('pulse',live?frames.takeActivity():'')
    }).catch(()=>end('expired')).finally(()=>{checking=false})
  },driver.tickMs)
  timer.unref()
  res.once('close',()=>end('cancelled'))
  child.once('error',()=>end('failed'))
  child.stdin.on('error',()=>{if(!finishing)end('failed')})
  const fail=()=>end('failed')
  child.stdout.on('error',fail)
  child.stderr.on('error',fail)
  let status=''
  child.stderr.on('data',(chunk:Buffer)=>{
    if(ended)return
    status+=chunk.toString('utf8')
    if(status.length>4096){end('failed');return}
    const codes=status.split('\n')
    status=codes.pop()??''
    for(const code of codes){
      if(code==='approved'&&permit==='waiting'&&!live){
        permit='checking'
        void validate(req,id).then(()=>{
          if(ended)return
          permit='granted'
          child.stdin.write('begin\n')
        }).catch(()=>end('expired'))
      }else if(code==='listening'&&permit==='granted'&&!live){
        live=true
        started=Date.now()
        emit('listening')
      }else if(code==='listening'||code==='approved'){
        end('failed')
      }else if(Object.hasOwn(messages,code))end(code)
      else if(live&&!ended&&speakers){
        const detail=speakers.read(code)
        if(detail)emit('speaker',detail)
      }
    }
  })
  child.stdout.on('data',(pcm:Buffer)=>{
    try{if(!ended&&live)frames.write(pcm)}
    finally{pcm.fill(0)}
  })
  child.once('close',code=>{
    if(ended)return
    if(!live||!finishing||code!==0){end('failed');return}
    frames.finish()
    void queue.then(()=>end())
  })
  emit('confirm')
  return session
}
