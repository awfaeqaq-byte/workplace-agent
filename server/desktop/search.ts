// Runs in an isolated world. Never collect user-entered values, submit the
// actual form, dispatch Enter, or propagate hidden fields and tracking IDs.
export function siteSearch(term:string){
  const boxes=[...document.querySelectorAll<HTMLInputElement>('input:not([disabled]):not([readonly])')].filter(input=>{
    if(!['text','search'].includes(input.type)||!input.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return false
    const r=input.getBoundingClientRect()
    const label=input.placeholder+' '+(input.getAttribute('aria-label')??'')
    return r.width>0&&r.height>0&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===input&&
      (input.type==='search'||input.getAttribute('role')==='searchbox'||/搜[索一]|站内搜|search/i.test(label))
  })
  if(boxes.length!==1)return
  const input=boxes[0],form=input.form
  if(form&&form.method!=='get')return
  if(location.origin==='https://www.douyin.com')return location.origin+'/search/'+encodeURIComponent(term)
  if(!form||!['q','wd','keyword','query','search','s'].includes(input.name))return
  const target=new URL(form.action)
  if(target.origin!==location.origin||target.username||target.password||
    !/^\/(?:s|search|find|search_result|results|query)(?:\.(?:html|php))?\/?$/i.test(target.pathname))return
  target.hash=''
  target.search=new URLSearchParams([[input.name,term]]).toString()
  return target.href
}
