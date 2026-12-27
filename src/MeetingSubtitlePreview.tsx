import {Captions} from 'lucide-react'
import {transcriptLimit} from '../shared/meeting-desk.ts'
import {parseSubtitles,subtitleLabel,subtitleTranscript,type SubtitleReview} from '../shared/meeting-subtitles.ts'
import {Overlay} from './ui.tsx'
import './meeting-subtitles.css'

export type SubtitleDraft={id:string;day:string;original:string;review:SubtitleReview}
const linesOf=(lines:number[])=>{
  const unique=[...new Set(lines)]
  return '第 '+unique.slice(0,5).join('、')+' 行'+(unique.length>5?'等 '+unique.length+' 处':'')
}

export function previewData(draft:SubtitleDraft){
  const {review,original}=draft
  const all=subtitleTranscript(review)
  // A second export often contains all prior captions. Do not duplicate a
  // cancellation or undo an edit by appending the original behind it.
  const old=original.split('\n').map(s=>s.trim())
  const existing=new Set(old)
  const labelled=new Map<string,number>()
  old.forEach((s,i)=>{
    const stamp=/^\[(\d\d:\d\d(?::\d\d)?)\]\s+/.exec(s)
    if(!stamp)return
    const name=subtitleLabel(s.slice(stamp[0].length))?.name
    if(name)labelled.set(stamp[1]+' '+name,i+1)
  })
  const clashes:number[]=[]
  const fresh=all?all.split('\n').filter((s,i)=>{
    if(existing.has(s))return false
    const row=review.lines[i]
    const line=labelled.get(row.time+' '+row.speaker)
    if(line)clashes.push(line)
    return true
  }):[]
  const repeated=all?review.lines.length-fresh.length:0
  const text=fresh.join('\n')
  const count=original.length+(original&&!original.endsWith('\n')?1:0)+text.length
  const missing=review.lines.filter(line=>!line.speaker).length
  const issue=review.invalid.length?
    '文件'+linesOf(review.invalid)+'缺少有效时间轴、正文或一致的发言标签。请修正后重选，未导入任何片段。':
    parseSubtitles(original)?'原文中还有带时间轴的原始字幕。请先单独核对，避免混合格式。':
    clashes.length?'原文'+linesOf(clashes)+'已有同一时间、同一姓名的不同发言。请先对照两个版本，未覆盖或追加。':
    count>transcriptLimit?'追加后共 '+count.toLocaleString()+' 个字符，超过 30,000。请按议题拆分文件，未截取部分内容。':
    repeated===review.lines.length?'这些字幕已在原文中，不会重复追加。':''
  return {text,count,repeated,missing,issue,adding:fresh.length}
}

export default function MeetingSubtitlePreview({draft,close,apply}:{
  draft:SubtitleDraft;close:()=>void;apply:()=>void
}){
  const {review,day}=draft
  const {text,count,repeated,missing,issue,adding}=previewData(draft)
  return <Overlay title="核对字幕" sub={review.format+' · 本机预览'} close={close}>
    <div className="ms-preview">
      <div className="ms-total"><Captions size={20}/><strong>已识别 {review.cues} 个时间段</strong>
        {!review.invalid.length&&<span>整理为 {review.lines.length} 行</span>}</div>
      {issue&&<p className="meet-warning" role="alert">{issue}</p>}
      {!!review.gaps.length&&<p className="meet-warning">文件{linesOf(review.gaps)}的字幕编号不连续，可能缺少发言。请和原文件核对。</p>}
      {!!review.uncertain.length&&<p className="meet-warning">文件{linesOf(review.uncertain)}附近，同名发言的时间重叠且内容不同。标为「发言人待核」，请核实后修改原文。</p>}
      {!!missing&&<small>{missing} 行没有发言人，不沿用上一人的身份。</small>}
      {!!review.overlaps&&<small>{review.overlaps} 段与前文时间重叠。
        {!!review.duplicates&&'已略去 '+review.duplicates+' 条同名重复发言。'}
        {!!review.extended&&'已用较完整的同名发言补全 '+review.extended+' 条滚动字幕。'}</small>}
      {!!repeated&&!issue&&<p className="meet-warning">其中 {repeated} 行已在原文中，仅追加 {adding} 行。请核对是否来自同一场会议。</p>}
      {text&&<>
        <label>{issue?'新文件中的不同原话（仅供核对）':'即将追加的原文'}<textarea readOnly spellCheck={false} rows={7} value={text}/></label>
        <small>方括号里是播放位置。{day?'「明天」等日期按会议日期 '+day+' 推算。':'请先确认会议日期。'}
          {!issue&&'追加后 '+count.toLocaleString()+' / 30,000 字符。'}</small>
      </>}
      <div className="actions-row end">
        <button className="btn" onClick={close}>{issue?'返回原文':'取消'}</button>
        {!issue&&<button className="btn primary" onClick={apply}>确认追加字幕</button>}
      </div>
    </div>
  </Overlay>
}
