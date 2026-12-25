import { promisify } from 'node:util'
import { execFile, spawn } from 'node:child_process'
import { mkdir, readFile, writeFile, access, unlink, mkdtemp, symlink, rmdir, rename } from 'node:fs/promises'
import { join, resolve,dirname } from 'node:path'
import { devNull, tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import pg from 'pg'

const run = promisify(execFile)
export const localRoot = resolve(process.env.NEXUS_DATA_DIR ?? '.local/dev')
const exeOptions = { windowsHide: true, timeout: 50_000, env: { ...process.env, LC_MESSAGES: 'C' } }
const databaseDir = join(localRoot, 'pgdata')
const confFile = join(localRoot, 'connection.json')

// initdb uses the executable's ANSI install path while bootstrapping UTF-8
// catalogs on Windows. A temporary junction gives the bundled binaries an
// ASCII path without copying files or changing the actual database location.
async function initialize(binary:string,args:string[]) {
  if(process.platform!=='win32'||/^[\x20-\x7e]+$/.test(binary))return run(binary,args,exeOptions)
  const bases=[tmpdir(),join(process.env.SystemRoot??'C:\\Windows','Temp')]
  let tmp:string|undefined
  for(const base of bases){
    if(!/^[\x20-\x7e]+$/.test(base))continue
    tmp=await mkdtemp(join(base,'nexus-init-')).catch(()=>undefined)
    if(tmp)break
  }
  if(!tmp)throw Error('本机数据库无法创建初始化路径。请将演示包解压到英文目录。')
  const link=join(tmp,'native')
  try{
    await symlink(dirname(dirname(binary)),link,'junction')
    return await run(join(link,'bin','initdb.exe'),args,exeOptions)
  }finally{
    await unlink(link).catch(()=>{})
    await rmdir(tmp).catch(()=>{})
  }
}

async function nextPort() {
  const net = createServer()
  await new Promise<void>((done, fail) => net.once('error', fail).listen(0, '127.0.0.1', done))
  const bound = net.address()
  net.close()
  if (!bound || typeof bound === 'string') throw new Error('未获取本机端口')
  return bound.port
}

async function portInUse(port:number) {
  const probe=createServer()
  try{
    await new Promise<void>((ok,fail)=>probe.once('error',fail).listen(port,'127.0.0.1',ok))
    return false
  }catch(e){
    if(['EADDRINUSE','EACCES'].includes((e as NodeJS.ErrnoException).code??''))return true
    throw e
  }finally{
    if(probe.listening)await new Promise<void>(ok=>probe.close(()=>ok()))
  }
}

export async function connection():Promise<pg.PoolConfig> {
  const file = JSON.parse(await readFile(confFile, 'utf8'))
  if (!Number.isSafeInteger(file.port) || file.port<1024 || file.port>65535 || !/^[a-f0-9]{64}$/.test(file.password)) throw Error('本地数据库配置无效')
  return { host:'127.0.0.1', user:'nexus_init', database:'postgres', password:file.password,
    port:file.port, connectionTimeoutMillis: 4000, idleTimeoutMillis: 8_000,
    statement_timeout: 10_000, application_name: 'Nexus workbench' }
}

// Use the platform binaries supplied by embedded-postgres. On Windows invoke pg_ctl
// directly for a clean checkpoint and shutdown instead of terminating its process tree.
export async function openCluster() {
  const name = '@embedded-postgres/' + (process.platform === 'win32' ? 'windows' : process.platform) + '-' + process.arch
  const { initdb, pg_ctl } = await import(name) as {initdb:string, pg_ctl:string}
  await mkdir(localRoot, {recursive:true,mode:0o700})
  const exists = (file:string) => access(file).then(()=>true,()=>false)
  if (!await exists(confFile)) {
    await writeFile(confFile, JSON.stringify({password:randomBytes(32).toString('hex'),port:await nextPort()}), {mode:0o600,flag:'wx'})
  }
  const config = await connection()
  if (!await exists(join(databaseDir,'PG_VERSION'))) {
    const passfile = join(localRoot, 'init-password-' + randomBytes(8).toString('hex'))
    await writeFile(passfile, String(config.password)+'\n',{mode:0o600,flag:'wx'})
    try {
      await initialize(initdb, ['-D',databaseDir,'-U','nexus_init','--pwfile='+passfile,'--auth=scram-sha-256','--encoding=UTF8','--locale=C'])
    } finally {
      await unlink(passfile).catch(()=>{})
    }
  }
  const status = await run(pg_ctl, ['status','-D',databaseDir],exeOptions).then(()=>true,()=>false)
  if (!status) {
    // Never change a running cluster. An unrelated listener may have taken
    // yesterday's ephemeral port while the demo was stopped.
    if(!await exists(join(databaseDir,'postmaster.pid')) && await portInUse(config.port!)){
      const freshPort=await nextPort()
      const temp=confFile+'.'+randomBytes(8).toString('hex')+'.pending'
      await writeFile(temp,JSON.stringify({password:config.password,port:freshPort}),{mode:0o600,flag:'wx'})
      try{await rename(temp,confFile)}finally{await unlink(temp).catch(()=>{})}
      config.port=freshPort
    }
    // Only the port is interpolated into pg_ctl's -o option. It is a validated integer.
    const options = `-h 127.0.0.1 -p ${config.port} -c max_connections=36 -c shared_buffers=32MB -c timezone=UTC -c log_min_messages=warning`
    // No inherited pipe handles: Windows postmaster keeps pg_ctl's descriptors alive.
    await new Promise<void>((ok,fail)=>{
      const privateLog=process.env.NEXUS_PRIVATE_LOG==='1'
      const ctl=spawn(pg_ctl,['start','-w','-t','35','-D',databaseDir,'-l',privateLog?devNull:join(localRoot,'postgres.log'),'-o',options],
        {...exeOptions,stdio:'ignore'})
      ctl.once('error',fail)
      ctl.once('exit',code=>code===0?ok():fail(Error(privateLog?'数据库未启动，请检查目录权限、磁盘空间和端口。':'数据库未启动，详见 '+join(localRoot,'postgres.log'))))
    })
  }
  const pool = new pg.Pool({...config, max:10})
  pool.on('error', e => console.warn('本地数据库连接断开',e.message))
  // Windows PostgreSQL may return data_directory using the active ANSI code
  // page. Bind the connection to the live postmaster in this directory with
  // its ASCII process id instead. A different instance cannot share that PID.
  const pid=(await readFile(join(databaseDir,'postmaster.pid'),'ascii')).split(/\r?\n/)[0]
  const {rows:[row]} = await pool.query("SELECT split_part(pg_read_file('postmaster.pid',0,16), E'\\n',1) AS pid")
  if (!/^[0-9]+$/.test(pid) || row.pid.trim()!==pid) {
    await pool.end()
    throw Error('数据库目录不匹配')
  }
  // A second service may use a different HTTP port but must never take over
  // the first one's database or shut it down when its own startup fails.
  const lease=await pool.connect()
  const held=await lease.query('SELECT pg_try_advisory_lock(692014) AS mine')
  if(!held.rows[0].mine){
    lease.release()
    await pool.end()
    throw Error('当前工作区已由另一个 Nexus 实例使用')
  }
  lease.on('error',e=>console.warn('本地服务锁连接中断',e.message))
  let closed = false
  return {
    pool, config, reused:status,
    async stop() {
      if (closed) return
      closed=true
      lease.release(true)
      await pool.end()
      await run(pg_ctl, ['stop','-m','fast','-w','-D',databaseDir,'-t','25'],exeOptions)
    }
  }
}
