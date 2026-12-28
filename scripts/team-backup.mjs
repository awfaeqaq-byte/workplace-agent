// Offline administration. The command never opens the HTTP service or reads
// launch secrets, model assets, environment files, feeds or browser profiles.
import {randomUUID} from 'node:crypto'
import {resolve,join,dirname} from 'node:path'
import {lstat,mkdir,mkdtemp,link,open,readdir,rename,rm,rmdir,unlink} from 'node:fs/promises'
import {isDeepStrictEqual,parseArgs} from 'node:util'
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
  io.on('close',()=>abort.abort())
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
async function syncDirectory(path){
  if(process.platform==='win32')return
  try{
    const dir=await open(path,'r')
    try{await dir.sync()}finally{await dir.close()}
  }catch(e){
    if(!['EINVAL','ENOTSUP','EISDIR'].includes(e.code))throw e
  }
}
async function publishArchive(path,bytes){
  // A killed write can leave a private .part, never a half-written .nxs.
  // Linking the flushed inode refuses even a concurrent file or symlink.
  const parent=dirname(path)
  const pending=join(parent,'.nexus-backup-'+randomUUID()+'.part')
  await writeSealed(pending,bytes)
  try{
    await link(pending,path)
  }catch(e){
    if(e.code==='EEXIST')throw Error('目标文件已存在，请使用新的文件名。')
    if(['EPERM','ENOSYS','ENOTSUP'].includes(e.code))throw Error('请先在支持硬链接的本机目录备份并校验，再复制到目标介质。')
    throw e
  }finally{await unlink(pending)}
  await syncDirectory(parent)
}
async function stopped(path){
  for(const file of ['service.json','launcher.lock','pgdata/postmaster.pid']){
    if(await exists(join(path,file)))throw Error('数据目录可能正在使用。请先正常停止本目录的服务。')
  }
  for(const file of ['pgdata/PG_VERSION','pgdata/global/pg_control','connection.json']){
    const info=await lstat(join(path,file)).catch(e=>{if(e.code!=='ENOENT')throw e})
    if(!info?.isFile()||!info.size)throw Error('数据库目录缺少必要文件或文件无效。')
  }
}
// The handoff can take minutes. Check the stopped cluster's file identities,
// sizes and modification metadata again without reading any credentials.
async function inventory(stage){
  const entries=new Map()
  async function visit(folder){
    for(const name of await readdir(folder)){
      const file=join(folder,name)
      const info=await lstat(file,{bigint:true})
      if(info.isDirectory())await visit(file)
      else if(!info.isFile()||info.nlink!==1n)throw Error('临时恢复目录已变化，请重新恢复。')
      entries.set(file,[info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs])
    }
  }
  await visit(stage)
  return entries
}
async function database(path,restore,work){
  if(!restore)await stopped(path)
  process.env.NEXUS_DATA_DIR=path
  // postgres.ts binds its directory on import. Keep the private staging
  // instance separate from a subsequent open of the published directory.
  const {openCluster,localRoot}=await import(restore?'../server/postgres.ts?team-restore':'../server/postgres.ts')
  if(localRoot!==path)throw Error('数据库目录已在此进程锁定，请另开命令。')
  const db=await openCluster()
  try{return await work(db.pool)}finally{await db.stop()}
}

const conflict='恢复目录已存在，请指定全新目录。'
async function publishDatabase(stage,path){
  // On POSIX rename() alone would replace a concurrently created *empty*
  // directory. Claim the final name exclusively only once everything is ready.
  let reserved=false
  try{
    if(process.platform!=='win32'){
      await mkdir(path,{mode:0o700})
      reserved=true
    }
    await rename(stage,path)
  }catch(e){
    if(reserved)await rmdir(path).catch(()=>{})
    if(['EEXIST','ENOTEMPTY'].includes(e.code)||await exists(path))throw Error(conflict)
    throw e
  }
}
async function restoreDatabase(path,restore,deliver){
  const parent=dirname(path)
  const stage=await mkdtemp(join(parent,'.nexus-restore-'))
  const original=await lstat(stage)
  const owned=async()=>{
    const now=await lstat(stage).catch(()=>undefined)
    return now?.isDirectory()&&original.dev===now.dev&&original.ino===now.ino
  }
  let published=false
  try{
    const codes=await database(stage,true,restore)
    await stopped(stage)
    const before=await inventory(stage)
    await deliver(codes)
    if(!await owned()||!isDeepStrictEqual(before,await inventory(stage)))
      throw Error('临时恢复目录已变化，请重新恢复。')
    await stopped(stage)
    await syncDirectory(stage)
    await publishDatabase(stage,path)
    published=true
    await syncDirectory(parent)
  }finally{
    process.env.NEXUS_DATA_DIR=path
    // A failed shutdown may leave a live server. Never delete its directory.
    if(!published&&await owned()&&!await exists(join(stage,'pgdata/postmaster.pid')))
      await rm(stage,{recursive:true,maxRetries:3})
  }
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
    if(await exists(path))throw Error(conflict)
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
      await publishArchive(resolve(v.out),seal(snapshot,pass))
      return '已密封。'+summary(snapshot)
    }
    const raw=await readSealed(resolve(v.in),pass)
    const warning=Object.hasOwn(raw?.data??{},'live_creates')?'':' 旧备份缺少职责创建记录，请先核对原职责，勿直接重放旧请求。'
    const verified=validateSnapshot(raw)
    if(mode==='verify')return '已校验认证标签与数据结构。'+summary(verified)+warning
    await restoreDatabase(path,pool=>restoreTeams(pool,verified),adapters.deliver??(async codes=>{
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
    }))
    return '已恢复到新目录。请在成员与设备中输入新管理恢复码。'+summary(verified)+warning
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
