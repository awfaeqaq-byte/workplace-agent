import {workspaceFetch} from './workspace-intent.ts'
import type { Actor } from '../shared/flows.ts'
import { areas, type Attention, type Snapshot } from '../shared/today.ts'
import { unread } from './live-badges.ts'

export async function readOverview(actor:Actor, revision:number, signal:AbortSignal):Promise<Snapshot> {
  const response = await workspaceFetch('/v1/today', {
    cache:'no-store',
    headers:{'x-session-revision':String(revision)},
    signal:AbortSignal.any([signal, AbortSignal.timeout(10000)])
  })
  if (!response.ok) throw Object.assign(Error('工作台暂时不可用'), {status:response.status})
  const data:Snapshot = await response.json()
  if (data.actor !== actor) throw Object.assign(Error('工作区已切换'), {status:409})
  // Older local services may still be serving their previous projection after
  // a UI-only update. Their counters remain truthful, but details are missing.
  return {...data, waiting:data.waiting ?? [], running:data.running ?? [], reuse:data.reuse ?? []}
}

export const openItems = (items:Attention[]) =>
  items.filter(item => !item.readStamp || unread({id:item.id, at:item.readStamp}))

export type Jump = {
  title:string
  href:string
  note:string
  words?:string
  kind?:'job'|'meeting'|'live'|'handoff'|'studio'|'bridge'|'companion'
}

const keywords:Record<string,string> = {
  today:'首页 工作台 今日 待处理 待办 进度 任务 主页 home',
  assistant:'聊天 询问 助手 对话 chat 写邮件',
  live:'跟进 追踪 监控 跟踪 复查 调研 关注 价格 设备 机械臂 政策 投标 CRM 客户 商机',
  studio:'执行 自动化 工具 计算 复算 表格 模板 CSV 分析 委托 代码 MCP',
  companion:'习惯 记忆 个人建议 稍后提醒 偏好 勿扰 线索 收件箱',
  'meeting-desk':'字幕 会议纪要 跟进 邀请 承诺 开会 发言',
  handoff:'协作 跨部门 核对 共享 转交 分享 回复 工单',
  bridge:'回执 回调 接口 事件 审批 提交 对账 连接器',
  team:'邀请 同事 成员 团队 设备 管理 权限 恢复码 安全 配对 设置',
  desk:'网页 工作区 在线浏览 网址 浏览器 核阅'
}
export function pageJump(name:string,title:string,note:string):Jump {
  return {title, href:'#/'+name, note, words:keywords[name] ?? name}
}

export function overviewJumps(s:Snapshot):Jump[] {
  const hits:Jump[] = []
  const seen = new Set<string>()
  function add(hit:Jump) {
    const key = hit.href+'\n'+hit.title
    if (seen.has(key)) return
    hits.push(hit)
    seen.add(key)
  }
  for (const record of [...openItems(s.focus),...s.running,...s.waiting,...s.history]) {
    add({title:record.title, note:areas[record.area]+' · '+record.reason, href:record.href, kind:record.area})
  }
  for (const check of s.next) {
    add({title:check.title, note:check.kind+' · '+(check.busy?'正在处理':'计划跟进'), href:check.href, kind:'job'})
  }
  return hits
}

const fold = (s:string) => s.normalize('NFKC').toLowerCase().replace(/\s/g,'')
export function matchingJumps(query:string, pages:Jump[], records:Jump[]):Jump[] {
  const pieces = query.trim().split(/\s+/).map(fold).filter(Boolean)
  if (!pieces.length) return [...records.slice(0,4), ...pages.filter(v=>!v.note.includes('场景演练'))].slice(0,14)
  return [...pages,...records].map(hit=>{
    const title=fold(hit.title)
    const tags=fold([hit.note,hit.words].join(' '))
    const score=pieces.reduce((score,term)=>{
      if (score<0) return -1
      if (title===term) return score+12
      if (title.startsWith(term)) return score+7
      if (title.includes(term)) return score+4
      return tags.includes(term)?score+1:-1
    },0)
    return {score,hit}
  }).filter(item=>item.score>=0).sort((a,b)=>b.score-a.score).map(v=>v.hit)
}
