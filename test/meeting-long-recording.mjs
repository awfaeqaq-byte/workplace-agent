// Optional local soak test. Synthesize all media and use an isolated workspace.
// No microphone, account, external platform, or user-supplied recording.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdir,mkdtempDisposable,readFile,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {withTestWorkbench} from './meeting-server.mjs'

if(process.platform!=='darwin')throw Error('本次长录音回放需要 macOS 的 Tingting、say 和 afconvert。')
await mkdir('.local',{recursive:true})
await using tmp=await mkdtempDisposable(resolve('.local/meeting-long-'))
const recorded=join(tmp.path,'meeting.m4a')
const count=898,rate=16000,slot=4*rate*2 // 59 min 52 s, one phrase per four seconds
const create=async(index,phrase)=>{
  const source=join(tmp.path,index+'.aiff'),wave=join(tmp.path,index+'.wav')
  execFileSync('/usr/bin/say',['-v','Tingting','-r','175','-o',source,phrase])
  execFileSync('/usr/bin/afconvert',['-f','WAVE','-d','LEI16@16000','-c','1',source,wave])
  const bytes=await readFile(wave)
  const start=bytes.indexOf('data')
  assert(start>=0)
  const pcm=bytes.subarray(start+8,start+8+bytes.readUInt32LE(start+4))
  assert(pcm.length>8000&&pcm.length<slot-rate,'合成语速与区间不匹配，请检查 Tingting 声线')
  return pcm
}

async function fixture(){
  const phrases=['今天讨论生产线。','明天核对库存。','请确认设备价格。','旧设备还能用吗？','我们决定采用新的测试方案。']
  const clips=[]
  for(const [i,phrase] of phrases.entries())clips.push(await create(i,phrase))
  const wav=Buffer.alloc(44+slot*count)
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8)
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22)
  wav.writeUInt32LE(rate,24);wav.writeUInt32LE(rate*2,28);wav.writeUInt16LE(2,32)
  wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40)
  // Keep the decision unique and at the very end to detect incomplete reports.
  for(let i=0;i<count;i++)clips[i===count-1?clips.length-1:i%(clips.length-1)].copy(wav,44+i*slot)
  const source=join(tmp.path,'meeting.wav')
  await writeFile(source,wav)
  execFileSync('/usr/bin/afconvert',['-f','m4af','-d','aac','-b','48000',source,recorded])
}
await fixture()
await withTestWorkbench(async({root,p,api,btn})=>{
  const unexpected=[]
  p.on('request',r=>{
    const url=new URL(r.url())
    if(!/^https?:$/.test(url.protocol))return
    if(url.origin!==root){unexpected.push('外部网络');return}
    // This local capability probe returns only the availability of Codex and storage.
    if(url.pathname==='/v1/chat/meeting-minutes'&&r.method()==='GET'&&!url.search&&!r.postData())return
    if(/^\/v1\/chat\/(?:meeting-minutes|send)$/.test(url.pathname))unexpected.push(r.method()+' '+url.pathname)
  })
  assert((await api('meetings/speech')).ready,'请先安装语音模型')
  await p.goto(root+'/#/assistant')
  await p.getByRole('textbox',{name:'给管家发消息'}).fill('帮我把录音转成会议纪要')
  await p.getByText(/前往会议管家/).waitFor()
  await btn('发送消息').click()
  await p.getByLabel(/我已获准将本场/).check()
  await btn('邀请入会').click()
  await p.locator('.mc-ready').waitFor()
  await p.getByRole('checkbox',{name:/已取得参会人同意/}).check()
  const t=Date.now()
  await p.getByLabel('选择会议录音',{exact:true}).setInputFiles(recorded)
  const ready=p.getByText(/录音已转写为/).first()
  const error=p.locator('.mc-capture [role="alert"]').first()
  await ready.or(error).first().waitFor({timeout:720_000})
  if(await error.isVisible())throw Error(await error.innerText())
  const elapsed=Date.now()-t
  await btn('结束并生成纪要').click()
  await p.locator('.mm').getByText(/测试方案/).first().waitFor()
  const raw=await p.getByLabel('会议原文',{exact:true}).inputValue()
  const lines=raw.split('\n')
  assert.equal(lines.length,count)
  assert(lines[0].startsWith('[00:00]'))
  assert(/^\[59:4[78]\].*测试方案/.test(lines.at(-1)),lines.at(-1))
  const pending=p.waitForEvent('download')
  await btn('导出原文').click()
  const file=await pending
  assert.match(file.suggestedFilename(),/\.txt$/)
  assert(await readFile(await file.path(),'utf8')===raw,'导出文字应与会议原文完全一致')
  assert.deepEqual(unexpected,[])
  assert.equal((await api('live')).jobs.length,0)
  console.log('PASS 59 分 52 秒合成 M4A，'+count+' 段，转写 '+elapsed+' ms。末句决议已进入纪要，TXT 逐字一致，无自动任务和外发。')
})
