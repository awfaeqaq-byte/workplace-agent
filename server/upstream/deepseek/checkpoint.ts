// Adapted from deepseek-ai/deepseek-harness @ feb0b027 (MIT, see HARNESS-LICENSE).
// packages/compaction/compaction-basic/src/recent-messages.ts: cutMiddle, recentMessages.
// packages/todo/tool-todo/src/reminder.ts: renderReminder.
// Nexus already joins calls and results by receipt. Keep each pair atomic and use
// an encoded character budget. A checkpoint never contains a citable tool result.
export function cutMiddle(text:string,limit:number){
  if(text.length<=limit)return text
  // The enclosing prompt budgets UTF-16 code units. Stay within that same
  // unit and move both cuts away from surrogate pairs, including emoji.
  const marker='…〔中段省略〕…'
  if(limit<marker.length)return limit>0?'…':''
  const room=limit-marker.length
  let head=Math.ceil(room/2),end=text.length-(room-head)
  if(head&&/[\uDC00-\uDFFF]/.test(text[head]))head--
  if(end<text.length&&/[\uDC00-\uDFFF]/.test(text[end]))end++
  return text.slice(0,head)+marker+text.slice(end)
}

export function recentMessages<T>(messages:readonly T[],budget:number,price:(item:T)=>number){
  const kept:T[]=[]
  let used=0
  for(let index=messages.length-1;index>=0;index--){
    const pair=messages[index]
    used+=price(pair)
    if(used>budget)break
    kept.push(pair)
  }
  return kept.reverse()
}

// Only the newest plan is a proposal. Reconcile it after the result arrives.
// Preserve the first unfinished item and whole neighbours. Closed items are
// supplied by the receipt ledger, never by model-supplied completion flags.
export function renderReminder(pending:readonly string[],maxChars=1100){
  const lines=[...new Set(pending)].map(text=>JSON.stringify(text))
  if(!lines.length)return
  const [anchor,...after]=lines
  const kept:string[]=[]
  let chars=0
  const take=(line:string)=>{
    const lineChars=line.length+1
    if(chars+lineChars>maxChars)return false
    kept.push(line)
    chars+=lineChars
    return true
  }
  if(take(anchor))for(const line of after)if(!take(line))break
  return {items:kept.map(line=>JSON.parse(line) as string),omitted:lines.length-kept.length}
}
