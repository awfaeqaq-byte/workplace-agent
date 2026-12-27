import {execFile} from 'node:child_process'
import {lstat} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import type {Pool} from 'pg'
import {scoped,setScope,type Context} from '../store.ts'

type Evidence={refs:string[];receipt?:string}
const exec=promisify(execFile)
// Never pass commit messages, branch names, authors, file paths or file contents
// to Codex. A path can only select a label from this fixed vocabulary.
const modules:[RegExp,string][]=[
  [/^shared\//,'共享契约'],
  [/^server\/(api\.ts$|[^/]+\/http\.ts$)/,'API'],
  [/^server\/(harness\.ts$|kernel\/agent\.ts$)/,'Harness'],
  [/^server\/(worker\.ts$|(?:live|kernel)\/runtime\.ts$)/,'Runtime'],
  [/^server\/peers\//,'小组互联'],
  [/^server\/chat\//,'对话'],
  [/^server\/agent\//,'电脑操作'],
  [/^server\/meetings\//,'会议'],
  [/^src\//,'界面'],[/^test\//,'测试'],
]
function areas(paths:string[]){
  return modules.filter(([pattern])=>paths.some(p=>pattern.test(p))).map(([,label])=>label).join('、')||'未归类'
}
const known=[
  ['server/api.ts','API 入口'],['shared/handoff.ts','共享协作契约'],['server/kernel/runtime.ts','Runtime'],
  ['server/harness.ts','Harness'],['server/chat/codex.ts','Codex 适配'],['server/peers/http.ts','互联接口'],
  ['src/PeerPanel.tsx','互联界面'],['test/peer-pair.mjs','双端联调测试'],
]
const unavailable='本机 Git 历史不可用，无法核实近期提交或未提交变动。'

// The service anchors reads to its own source root even when launched from
// another checkout. An unpacked ZIP must never inherit a parent repository.
const projectRoot=fileURLToPath(new URL('../../',import.meta.url))
export async function projectEvidence(signal:AbortSignal,root=projectRoot):Promise<Evidence>{
  signal.throwIfAborted()
  const present=await Promise.all(known.map(async([path,name])=>
    (await lstat(join(root,path)).catch(()=>null))?.isFile()?name:null))
  const refs=['本机源文件存在（未验证运行、部署或测试通过）　'+(present.filter(Boolean).join('、')||'未找到已知模块')]
  const meta=await lstat(join(root,'.git')).catch(()=>null)
  signal.throwIfAborted()
  if(!meta?.isDirectory()&&!meta?.isFile())return {refs:[...refs,unavailable]}
  const git=async(...args:string[])=>{
    const result=await exec('git',['--no-pager','--no-optional-locks','--no-replace-objects','--git-dir=.git','--work-tree=.',
      '-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null',...args],{
      cwd:root,signal,timeout:4000,windowsHide:true,maxBuffer:500_000,
      env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',
        GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'',GIT_NO_LAZY_FETCH:'1'},
    })
    return result.stdout
  }
  try{
    const head=(await git('rev-parse','--verify','HEAD')).trim()
    if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head))throw Error()
    const now=Math.floor(Date.now()/1000)
    const window=['--since='+(now-7*86400),'--until='+now]
    const diff=['--name-only','--ignore-submodules=all','--no-renames','--no-ext-diff','--no-textconv','-z']
    const [total,history,pending]=await Promise.all([
      git('rev-list','--count',...window,head,'--'),
      git('log',...window,'-3','--no-merges','--format=%x00%cs',...diff,head,'--'),
      git('diff-index',...diff,head,'--'),
    ])
    if(!/^\d{1,10}$/.test(total.trim()))throw Error()
    const receipt='本机Git近7天提交'+total.trim()+'次。'
    const changes=pending.split('\0').filter(Boolean)
    const lines=[receipt+'范围为当前本地版本的可见历史，不代表特定成员产出。']
    for(const entry of history.slice(1).split('\0\0').slice(0,3)){
      const [date,...files]=entry.split('\0')
      if(!/^\d{4}-\d{2}-\d{2}$/.test(date))continue
      const names=files.filter(Boolean).map(f=>f.replace(/^\n/,''))
      lines.push(date+' 同一非合并提交涉及 '+names.length+' 个文件　'+areas(names))
    }
    lines.push('已跟踪文件中可能未提交的变动 '+changes.length+' 个'+(changes.length?'　'+areas(changes):''))
    return {refs:[...refs,...lines],receipt}
  }catch{
    signal.throwIfAborted()
    return {refs:[...refs,unavailable]}
  }
}

// PostgreSQL applies the same per-tenant and per-role policies as the desks.
// Only numeric aggregates cross the database boundary.
export async function runtimeEvidence(pool:Pool,s:Context,signal:AbortSignal):Promise<Evidence>{
  signal.throwIfAborted()
  return scoped(pool,s,'studio-'+s.actor,async c=>{
    const {rows:[runs]}=await c.query(`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE state='done')::int AS done,
      count(*) FILTER (WHERE state='approval')::int AS approval,
      count(*) FILTER (WHERE state IN ('queued','running'))::int AS working,
      count(*) FILTER (WHERE state='failed')::int AS failed
      FROM (SELECT body->>'status' AS state FROM studio_runs) AS runs WHERE state<>'cancelled'`)
    signal.throwIfAborted()
    await setScope(c,s.tenant,'live-'+s.actor)
    const {rows:[jobs]}=await c.query(`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE state='active')::int AS active,
      count(*) FILTER (WHERE state IN ('queued','running'))::int AS working,
      count(*) FILTER (WHERE state='failed')::int AS failed,
      count(*) FILTER (WHERE state='paused')::int AS paused
      FROM (SELECT body->>'status' AS state FROM live_jobs) AS jobs WHERE state<>'revoked'`)
    signal.throwIfAborted()
    return {refs:[
      `本岗执行中心共${runs.total}项（不含取消），其中完成${runs.done}、待审批${runs.approval}、排队或运行${runs.working}、失败${runs.failed}。`,
      `本岗主动调查共${jobs.total}项（不含撤销），其中持续跟进${jobs.active}、排队或运行${jobs.working}、暂停${jobs.paused}、失败${jobs.failed}。`,
    ],receipt:`本岗执行中心任务${runs.total}项，主动调查${jobs.total}项。`}
  })
}
