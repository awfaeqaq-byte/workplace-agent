// Offline administration. The command never opens the HTTP service or reads
// launch secrets, model assets, environment files, feeds or browser profiles.
import {resolve,join} from 'node:path'
import {lstat,mkdir,access} from 'node:fs/promises'
import {parseArgs} from 'node:util'
import {createInterface} from 'node:readline/promises'
import {Writable} from 'node:stream'
import {readSealed,seal,writeSealed} from '../server/team/archive.ts'

const help=[
  'node scripts/team-backup.mjs backup  --data <已停机的目录> --out <新文件>',
  'node scripts/team-backup.mjs verify  --in <密封备份>',
  'node scripts/team-backup.mjs restore --in <密封备份> --data <不存在的新目录>',
  '备份、校验可加 --password-stdin，由密码管理器通过管道提供单行口令。恢复需要交互终端。',
].join('\n')

async function hidden(prompt){
  if(!process.stdin.isTTY||!process.stderr.isTTY)throw Error('需要可交互的终端。')
  const mute=new Writable({write(chunk,enc,cb){cb()}})
  const io=createInterface({input:process.stdin,output:mute,terminal:true,historySize:0})
  const abort=new AbortController()
  io.on('SIGINT',()=>abort.abort())
  process.stderr.write(prompt)
  try{return Buffer.from(await io.question('',{signal:abort.signal}),'utf8')}
  finally{io.close();process.stderr.write('\n')}
}
async function readPassword(mode,piped){
  if(piped){
    if(mode==='restore'||process.stdin.isTTY)throw Error('只允许备份和校验使用单行口令管道。')
    const chunks=[]
    let bytes=0
    for await(const chunk of process.stdin){
      bytes+=chunk.length
      if(bytes>1026)throw Error('口令过长。')
      chunks.push(chunk)
    }
    const pass=Buffer.concat(chunks)
    for(const chunk of chunks)chunk.fill(0)
    let end=pass.length
    if(pass[end-1]===10)end--
    if(pass[end-1]===13)end--
    const result=pass.subarray(0,end)
    if(result.includes(10)||result.includes(13))throw Error('管道只接受单行口令。')
    return result
  }
  const first=await hidden('密封口令（输入不显示）  ')
  if(mode==='backup'){
    const second=await hidden('再次输入口令  ')
    const equal=first.equals(second)
    second.fill(0)
    if(!equal){first.fill(0);throw Error('两次输入不一致。')}
  }
  return first
}
async function exists(path){
  try{await lstat(path);return true}catch(e){if(e.code!=='ENOENT')throw e;return false}
}
async function database(path,restore,work){
  if(restore)await mkdir(path,{mode:0o700})
  else{
    await access(join(path,'pgdata','PG_VERSION'))
    await access(join(path,'connection.json'))
    for(const file of ['service.json','launcher.lock','pgdata/postmaster.pid']){
      if(await exists(join(path,file)))throw Error('数据目录可能正在使用。请先正常停止本目录的服务。')
    }
  }
  process.env.NEXUS_DATA_DIR=path
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  if(localRoot!==path)throw Error('数据库目录已在此进程锁定，请另开命令。')
  const db=await openCluster()
  try{return await work(db.pool)}finally{await db.stop()}
}

// The injected adapters let an isolated recovery test check codes in memory.
// CLI parsing accepts neither passwords nor shell command strings.
export async function runTeamBackup(argv,adapters={}){
  const options={data:{type:'string'},in:{type:'string'},out:{type:'string'},'password-stdin':{type:'boolean'}}
  let parsed
  try{parsed=parseArgs({args:argv,options,allowPositionals:true,strict:true})}catch{throw Error(help)}
  const {values:v,positionals}=parsed
  const [mode]=positionals
  if(positionals.length!==1||!(mode==='backup'?v.data&&v.out&&!v.in:
    mode==='verify'?v.in&&!v.out&&!v.data:mode==='restore'&&v.in&&v.data&&!v.out&&!v['password-stdin']))throw Error(help)
  const path=v.data&&resolve(v.data)
  if(mode==='restore'){
    if(await exists(path))throw Error('恢复目录已存在，请指定全新目录。')
    if(!adapters.deliver&&(!process.stderr.isTTY||!process.stdin.isTTY))
      throw Error('恢复码仅在交互终端显示。请勿重定向或录制终端。')
  }
  if(mode==='backup'&&await exists(resolve(v.out)))throw Error('目标文件已存在，请使用新的文件名。')
  if(path)process.env.NEXUS_DATA_DIR=path
  const {summary,snapshotTeams,restoreTeams,validateSnapshot}=await import('../server/team/snapshot.ts')
  const pass=await (adapters.password??readPassword)(mode,v['password-stdin'])
  try{
    if(mode==='backup'){
      const snapshot=await database(path,false,snapshotTeams)
      await writeSealed(resolve(v.out),seal(snapshot,pass))
      return '已密封。'+summary(snapshot)
    }
    const verified=validateSnapshot(await readSealed(resolve(v.in),pass))
    if(mode==='verify')return '已校验认证标签与数据结构。'+summary(verified)
    const codes=await database(path,true,pool=>restoreTeams(pool,verified))
    if(adapters.deliver)await adapters.deliver(codes)
    else{
      // Alternate screen keeps credentials out of ordinary terminal scrollback.
      process.stderr.write('\x1b[?1049h\x1b[2J\x1b[H')
      try{
        for(const [n,entry] of codes.entries()){
          process.stderr.write('\x1b[2J\x1b[H管理员新恢复码（单次使用） '+(n+1)+' / '+codes.length+'\n请离线交付给本人，勿写入日志。\n\n')
          process.stderr.write(entry.name+' · '+entry.actor+'\n'+entry.code+'\n\n')
          const reply=await hidden('离线保存完毕后按回车清屏  ')
          reply.fill(0)
        }
      }finally{process.stderr.write('\x1b[2J\x1b[H\x1b[?1049l')}
    }
    return '已恢复到新目录。请在成员与设备中输入新管理恢复码。'+summary(verified)
  }finally{pass.fill(0)}
}

if(import.meta.main){
  try{console.log(await runTeamBackup(process.argv.slice(2)))}
  catch(err){
    const publicText=err.message===help||/^[\u4e00-\u9fff]/.test(err.message)&&!err.code
    console.error(publicText?err.message:'操作失败，请检查目录、文件权限、磁盘空间和本机数据库版本。目标目录未经验证时请勿启动。')
    process.exitCode=1
  }
}
