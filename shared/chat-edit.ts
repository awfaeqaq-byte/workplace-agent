// Shared by the editor and conversation service. Draft context is decided
// separately from the choice of tools, which never receives these edits.
export const supplied=/^(?:[^\n：:]{0,90}(?:下面|以下|这段|这句|下列|原文|这份材料|我提供|我给你|翻译|润色|改写|复述|\b(?:translate|summarize|rewrite|proofread|the following)\b)[^：:\n]{0,70})[：:\n]/i
export const transform=/(?:翻译|润色|改写|转述)(?:这句话|这段|以下|下面|成.{0,5}[：:]|[：:])|\b(?:translate|rewrite|paraphrase) (?:this|the following)\b/i
export const revision=/再(?:改|写|短|长|简|补|润|精|调|自然|口语|正式)|重新写|重写|修改|改(?:成|为|得|写|一下|下|回)|缩(?:短|至|成)|精简|润色|删(?:掉|去|除)|第二段|加一句|把.{0,8}改|不要提|去掉|短一|\b(?:rewrite|revise|shorten|rephrase|make it)\b/i
export const style=/再(?:来|加)|用(?:中|英|日|法|德|韩)文(?:吧|版)?$|换(?:个|成|种)|更(?:短|长|正式|自然|友好|客气|礼貌)|语气|口语|简短|翻译|少(?:点|些)|压缩|开头|结尾|加(?:上|个)|不提|换一|一句话|英文版|三句话|\b(?:shorter|longer|translate|more formal|remove|add a)\b/i
export const noWrite=/(?:别|不要|不用|不必|无需|不需要|不想|不准|先不|停止|取消|暂停).{0,6}(?:写|改|起草|拟稿|备稿|生成)|不改了|先这样|就这样|\b(?:do not|don't|never) (?:draft|write|revise|edit)\b/i

// An explicit pointer permits reviewing the document without rewriting it.
// Tone and length are ambiguous. Forward those edits to the model only if
// the conversation selector also identifies a revision.
const pointer=/(?:这份|这封|这篇|这段|上面|上一|刚才|原来|我(?:刚)?(?:改|编|写)(?:好|过)?的).{0,5}(?:稿|通知|正文|邮件|文案|文字|文档|段落)|(?:检查|看看|保留|继续|按).{0,5}(?:文稿|原稿|草稿|初稿|改动)|\b(?:this|my|the previous) (?:draft|document|email)\b/i
const followup=/^(?:请|帮我|麻烦|再|更|稍微|尽量|能不能|要|把它|please\s+)*(?:语气|简短|短|长|正式|自然|友好|客气|礼貌|口语|压缩|结尾|开头|翻译成|英文版|用.{1,2}文|换.{0,3}(?:语气|说法|措辞|表达|版本)|shorter\b|longer\b|more formal\b|translate (?:it|that)\b)/i
export function draftContext(goal:string){
  const text=goal.trim().replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|‘[^’]*’|`[^`]*`/g,' ')
  if(supplied.test(text)||transform.test(text)||noWrite.test(text))return
  if(pointer.test(text))return 'explicit'
  if(/(?:另|再|新)写一(?:封|份|篇|个)|怎么|如何|为什么|什么是/.test(text))return
  if(revision.test(text)||style.test(text)&&followup.test(text))return 'revision'
}
