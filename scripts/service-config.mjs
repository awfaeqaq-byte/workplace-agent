import {constants,openSync,fstatSync,closeSync,writeSync,renameSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {resolve,join} from 'node:path'
import {fileURLToPath} from 'node:url'

export const root=resolve(fileURLToPath(new URL('../',import.meta.url)))
export const labels={
  START:'正在启动本机工作台',READY:'数据库和两个后台进程就绪',END:'服务正常退出',
  STOPPING:'正在等待工作台与数据库正常退出',STOPPED:'服务已停止',
  MISSING:'未找到运行记录',MISMATCH:'运行记录与当前服务不匹配',UNSAFE:'数据路径或文件权限不安全',
  DB_LOCK:'该数据库已有服务使用',DB_ERROR:'数据库不可用，请检查磁盘空间、目录权限和连接配置',
  PORT:'本机端口已占用',BUILD:'未找到网页构建或服务依赖',CONFIG:'无效的配置、端口或命令',
  ACCESS:'文件或端口访问被拒绝',DOWN:'无法连接本机工作台，运行记录可能已过期',
  SCHEDULERS:'后台调度尚未就绪，请在对话的任务进度里查看后台服务',
  WORKERS:'后台进程未全部就绪',WAIT:'停止尚未完成，请先检查运行状态',
  FAIL:'服务意外退出，请检查运行环境和目录',LOG:'无法安全写入运行日志',LIVE:'持续调查暂不可用，后台会重试',
  WARN:'工作台报告异常，请查看当前健康状态',NO_OWNER:'运行记录不属于当前工作目录'
}
export const errorFor=code=>Object.assign(new Error(code),{serviceCode:code})
export function classify(error){
  if(Object.hasOwn(labels,error?.serviceCode))return error.serviceCode
  const msg=String(error)
  if(/EADDRINUSE/.test(msg))return 'PORT'
  if(/\[live\]/.test(msg))return 'LIVE'
  if(/EACCES|EPERM/.test(msg))return 'ACCESS'
  if(/当前工作区已由另一个/.test(msg))return 'DB_LOCK'
  if(/数据库|ENOSPC|initdb|pg_ctl|PostgreSQL|connection\.json/.test(msg))return 'DB_ERROR'
  if(/ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND/.test(msg))return 'BUILD'
  if(/无效的本机端口|NEXUS_PUBLIC_ORIGIN/.test(msg))return 'CONFIG'
  return 'WARN'
}
export function config(env=process.env){
  const profile=resolve(root,env.NEXUS_DATA_DIR||'.local/dev')
  const port=Number(env.NEXUS_PORT??4321)
  const ui=env.NEXUS_UI_DIR??'dist'
  if(!Number.isInteger(port)||port<1024||port>65535||
    !/^(?:dist|\.local\/[a-z0-9-]+-dist)$/.test(ui)||
    // oxlint-disable-next-line no-control-regex -- Reject or strip control bytes at the input boundary.
    [profile,root,process.execPath].some(s=>/[\u0000-\u001f\u007f]/u.test(s)))throw errorFor('CONFIG')
  if(profile===root||profile===join(root,ui)||profile.startsWith(join(root,ui)+'/'))throw errorFor('UNSAFE')
  return {profile,port,ui}
}

const xml=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const percent=s=>s.replaceAll('%','%%')
const quote=s=>'"'+percent(s).replaceAll('\\','\\\\').replaceAll('"','\\"')+'"'
export function definition(type,cfg){
  // Only opt-in templates. Do not persist inherited tokens, install, register,
  // or launch a manager. Never invoke a command interpreter.
  const env={NEXUS_DATA_DIR:cfg.profile,NEXUS_PORT:String(cfg.port),NEXUS_UI_DIR:cfg.ui}
  const args=[process.execPath,join(root,'scripts','service.mjs'),'run']
  const key=createHash('sha256').update(cfg.profile).digest('hex').slice(0,10)
  if(type==='launchd')return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<plist version="1.0"><dict>',
    '  <key>Label</key><string>local.nexus.workbench.'+key+'</string>',
    '  <key>WorkingDirectory</key><string>'+xml(root)+'</string>',
    '  <key>ProgramArguments</key><array>',
    ...args.map(s=>'    <string>'+xml(s)+'</string>'),'  </array>',
    '  <key>EnvironmentVariables</key><dict>',
    ...Object.entries(env).map(([k,v])=>'    <key>'+k+'</key><string>'+xml(v)+'</string>'),'  </dict>',
    '  <key>RunAtLoad</key><true/>',
    '  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>',
    '  <key>ThrottleInterval</key><integer>20</integer>',
    '  <key>ExitTimeOut</key><integer>90</integer>',
    '  <key>Umask</key><integer>63</integer>',
    '</dict></plist>'
  ].join('\n')
  if(type==='systemd')return [
    '[Unit]','Description=Nexus local workbench '+key,'StartLimitIntervalSec=300','StartLimitBurst=5',
    '','[Service]','Type=exec','WorkingDirectory='+percent(root),
    ...Object.entries(env).map(([k,v])=>'Environment='+quote(k+'='+v)),
    'ExecStart='+args.map(a=>quote(a.replaceAll('$','$$$$'))).join(' '),
    'Restart=on-failure','RestartSec=20s','TimeoutStopSec=90s','KillMode=mixed','UMask=0077',
    '','[Install]','WantedBy=default.target'
  ].join('\n')
  throw errorFor('CONFIG')
}
export function createLog(profile,limit=512*1024){
  const file=join(profile,'operations.log')
  const flags=constants.O_CREAT|constants.O_APPEND|constants.O_WRONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK
  const acquire=()=>{
    const fd=openSync(file,flags,0o600)
    const stat=fstatSync(fd)
    if(!stat.isFile()||stat.nlink!==1||stat.uid!==process.getuid()||(stat.mode&0o077)!==0){
      closeSync(fd)
      throw errorFor('UNSAFE')
    }
    return {fd,size:stat.size}
  }
  return code=>{
    // The record can contain only a time and a fixed event name. No raw error,
    // request, environment variable, path, subprocess line or SQL is logged.
    const key=Object.hasOwn(labels,code)?code:'WARN'
    const line=new Date().toISOString()+' '+key+' '+labels[key]+'\n'
    let fd
    try{
      const f=acquire()
      fd=f.fd
      if(f.size+Buffer.byteLength(line)>limit){
        closeSync(fd)
        fd=undefined
        renameSync(file,file+'.1')
        fd=acquire().fd
      }
      writeSync(fd,line)
    }catch{throw errorFor('LOG')}
    finally{if(fd!==undefined)closeSync(fd)}
  }
}
