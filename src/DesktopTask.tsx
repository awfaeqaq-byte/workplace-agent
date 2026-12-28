import {CircleCheck,Clock3,LoaderCircle,Square,X} from 'lucide-react'
import type {DesktopTask,FeedResult} from '../shared/desktop.ts'

const names={read:'读取页面',open:'打开链接',analyze:'分析页面',choose:'查找链接',visit:'打开网页',feed:'查看视频',terminal:'终端命令',browse:'连续浏览'}
const playback:Record<FeedResult['state'],string>={
  playing:'视频正在播放',paused:'视频已暂停',loading:'播放器还没就绪',login:'请在云电脑里登录后继续',
  verification:'需要你在云电脑里完成验证',unavailable:'没有识别到可操作的播放器',
  unchanged:'没有确认切换到其他视频，已停止滚动',wrongPage:'当前网页没有可核对的视频'
}
export const desktopTaskName=(task:DesktopTask)=>names[task.kind]
export function desktopTaskText(task:DesktopTask){
  const {step,state,kind}=task
  if(kind==='terminal'){
    if(state==='running')return step==='executing'?'正在执行命令':'已受理，等待启动'
    if(state==='stopped')return '已停止命令，已写入的文件会保留'
    if(state==='interrupted')return '任务中断，请先检查终端和文件'
    if(state==='done'&&step==='exited')return '命令已结束，退出码为 0'
    if(step==='timeout')return '运行超时，命令已停止'
    if(step==='output_limit')return '输出超过上限，命令已停止'
    return '命令未成功，请检查终端'
  }
  if(state==='running'){
    if(step==='awaiting_verification')return '已暂停，请在云电脑里完成验证'
    if(step==='awaiting_login')return '已暂停，请在云电脑里登录'
    if(step==='checking')return '正在重新核对画面'
    if(step==='locating')return '正在本机定位画面中的链接'
    if(step==='searching')return '正在站内搜索'
    if(step==='scrolling')return '正在翻页查看'
    if(step==='returning')return '正在返回先前的页面'
    if(step==='navigating')return '正在打开网页'
    if(step==='navigated')return '网页已打开，正在核对状态'
    if(step==='checking_feed')return '正在检查视频播放状态'
    if(step==='switching_feed')return '正在切换视频'
    if(step==='opened')return '已打开链接，正在整理新页面'
    if(step==='thinking')return kind==='choose'?'正在选择可见链接':'正在分析页面内容'
    return step==='opening'?'正在核对并打开链接':step==='reading'?'正在读取当前页面':'任务已受理'
  }
  if(Object.hasOwn(playback,step))return playback[step as FeedResult['state']]
  if(state!=='done'){
    if(step==='handoff_timeout')return '等待验证超时，任务已停止'
    if(step==='incomplete')return '已停止浏览，未能核实全部内容'
    if(step==='selection_failed')return '选链失败，未打开新链接'
    if(step==='summary_unavailable')return '已读取页面，暂时无法生成摘要'
    if(step==='opened_no_summary')return '已打开链接，暂时无法生成摘要'
    const end=state==='interrupted'?'任务中断':state==='stopped'?'已停止协助':'未能完成'
    if(step==='opened')return end+'，链接已打开'
    if(step==='navigated'||step==='checking_feed'&&kind==='visit')return end+'，网页已打开'
    if(['opening','stale','navigating','switching_feed'].includes(step))return end+'，请核对当前画面'
    if(step==='blocked')return '页面受限，请核对画面'
    return end
  }
  if(step==='navigated')return '已在云电脑浏览器中打开网页'
  if(step==='summarized')return '已核对网页并整理结果'
  if(step==='opened')return '已打开链接并读取新页面'
  if(step==='missing')return '没有找到匹配的可见链接'
  if(step==='ambiguous')return '找到多个同名链接，未打开'
  if(kind==='choose')return '已查看页面，未打开新链接'
  return '已读取当前页面'
}

export function DesktopTaskBar({task,cancel,dismiss,resume,resuming,remaining}:{task:DesktopTask;cancel:()=>void;dismiss:()=>void;resume?:()=>void;resuming?:boolean;remaining?:number}){
  const running=task.state==='running'
  const terminal=task.kind==='terminal'
  const Icon=resume?Clock3:running?LoaderCircle:task.state==='done'&&['seen','opened','navigated','playing','paused','exited','summarized'].includes(task.step)?CircleCheck:Clock3
  const when=new Date(task.updatedAt)
  return <section className={'ld-task'+(running?' live':'')+(resume?' waiting':'')} aria-label={terminal?'终端任务':'网页任务'}>
    <Icon size={16} className={running&&!resume?'spin':''} aria-hidden/>
    <b>{desktopTaskName(task)}</b><span role="status">{desktopTaskText(task)}</span>
    {resume&&remaining!==undefined&&<time role="timer" aria-label="剩余验证时间">剩余 {remaining} 秒</time>}
    {resume&&<button className="ld-resume" type="button" disabled={resuming||remaining===0} onClick={resume}>{resuming?'核对中…':'我已完成，继续'}</button>}
    {running?<button type="button" onClick={cancel}><Square size={12}/>{terminal?'停止命令':'停止协助'}</button>:<>
      <time dateTime={when.toISOString()} title={when.toLocaleString('zh-CN')}>{when.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})}</time>
      <button type="button" onClick={dismiss} aria-label={terminal?'收起终端任务记录':'收起网页任务记录'}><X size={15}/></button>
    </>}
  </section>
}
