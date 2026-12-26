export const compareDraft='对比刚才看的两条'
export type CompareRequest='recent'|'unsupported'
export type ComparisonSource={rank:number;kind:'article'|'video';readAt:number}
export type ComparisonPair=[ComparisonSource,ComparisonSource]

// Accept a complete request about previously opened results. A compound
// instruction is a local clarification, never authority to save or summarize.
const verb=/^(?:并排)?(?:对比|比较|对照|并排看)(?:一下|下)?/
const pair=/^(?:刚才|刚刚|刚|上次|最近)(?:看|读|打开|查看|点开|浏览|阅读)(?:了|过)?的?(?:这|那)?(?:两|二|2)(?:条|个|篇|页)(?:网页|页面|结果|内容|文章|视频|链接)?/
const extra=/^(?:[,，；;。]|再|并|然后|顺便|同时|写入|保存|发给|发送|总结|概括|分析|哪个|哪条|谁|的区别)/
export function comparisonRequest(line:string):CompareRequest|undefined{
  const phrase=line.replaceAll(' ','')
  const command=phrase.match(verb)
  const target=command?phrase.slice(command[0].length):phrase.replace(/^(?:把|将)/,'')
  const seen=target.match(pair)
  if(!seen)return
  const tail=target.slice(seen[0].length)
  if(command)return !tail?'recent':extra.test(tail)?'unsupported':undefined
  const ending=tail.match(verb)
  if(ending)return ending[0]===tail?'recent':'unsupported'
}

// Only evaluated immediately after a locally verified comparison or its
// clarification. Do not hijack an ordinary request about a different subject.
const both=/^(?:(?:这|那|刚才的|上面这)?(?:两|2)(?:条|篇|个|份|页)(?:网页|页面|视频|文章|资料|结果|内容|片段)?|(?:这份|刚才的|上面的)?(?:对照|对比)(?:结果|内容|表)?)/
const operation=/^(?:再|分别|一起|顺便)?(?:总结|归纳|概括|汇总|比较|对比|分析|整理|保存|写入|导出|另存|发送|转发|发给)(?:一下|下|为)?/
const opinion=/^哪(?:一)?(?:条|个|篇)(?:更|最|好|值得)/
export function comparisonFollowup(line:string){
  const phrase=line.replaceAll(' ','').replace(/^(?:把|将)/,'')
  const request=phrase.match(operation)
  if(request){
    const subject=phrase.slice(request[0].length)
    if(/^(?:网页|页面|视频|文章|搜索结果)?(?:的)?(?:可见)?(?:内容|要点|正文)?$/.test(subject))return true
    const target=subject.match(both)?.[0]
    return !!target&&/^(?:$|的|[,，。]|并|后|为|到|给)/.test(subject.slice(target.length))||
      /^(?:保存为|另存为|写入)/.test(phrase)
  }
  const action=phrase.replace(both,'')
  return opinion.test(action)||action!==phrase&&operation.test(action)
}
