import {nativeSearch} from '../../shared/web-intent.ts'

export class SearchUnavailable extends Error{}

// Use the same public endpoints as chat. A platform's search host can link
// back to its main site, but unrelated subdomains aren't thereby trusted.
const platforms=([
  {home:'www.bilibili.com',name:'B 站'},
  {home:'www.xiaohongshu.com',name:'小红书'}
] as const).map(({home,name})=>({home,name,search:new URL(nativeSearch(name,'').target).hostname}))
const platform=(host:string)=>platforms.find(p=>p.home===host||p.home==='www.'+host||p.search===host)
export function desktopSearchHost(host:string){
  return platform(host)?.home??host
}
export function sameDesktopSite(a:string,b:string){
  const from=new URL(a),to=new URL(b)
  return from.origin===to.origin||(from.protocol==='https:'||from.protocol==='http:')&&to.protocol==='https:'&&!from.port&&!to.port&&
    desktopSearchHost(from.hostname)===desktopSearchHost(to.hostname)
}
export function publicSearchTarget(from:string,term:string){
  const url=new URL(from),site=platform(url.hostname)
  if(site&&url.protocol==='https:'&&!url.port)return nativeSearch(site.name,term).target
}

// Runs in an isolated world. Never collect user-entered values, submit the
// actual form, dispatch Enter, or propagate hidden fields and tracking IDs.
export function siteSearch(term:string,publicTarget?:string){
  const boxes=[...document.querySelectorAll<HTMLInputElement>('input:not([disabled]):not([readonly])')].filter(input=>{
    if(!['text','search'].includes(input.type)||!input.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return false
    const r=input.getBoundingClientRect()
    const label=input.placeholder+' '+(input.getAttribute('aria-label')??'')
    return r.width>0&&r.height>0&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===input&&
      (input.type==='search'||input.getAttribute('role')==='searchbox'||/搜[索一]|站内搜|search/i.test(label)||
        !!input.closest('search,[role="search"]')||!!publicTarget&&/search/i.test(input.className+' '+input.id))
  })
  if(boxes.length!==1)return
  const input=boxes[0],form=input.form
  if(form&&form.method!=='get')return
  if(publicTarget){
    if(!form?.getAttribute('action'))return publicTarget
    const action=new URL(form.action),endpoint=new URL(publicTarget)
    if(action.origin===endpoint.origin&&action.pathname===endpoint.pathname&&!action.username&&!action.password)
      return publicTarget
  }
  if(location.origin==='https://www.douyin.com')return location.origin+'/search/'+encodeURIComponent(term)
  if(!form||!['q','wd','keyword','query','search','s'].includes(input.name))return
  const target=new URL(form.action)
  if(target.origin!==location.origin||target.username||target.password||
    !/^\/(?:s|search|find|search_result|results|query)(?:\.(?:html|php))?\/?$/i.test(target.pathname))return
  target.hash=''
  target.search=new URLSearchParams([[input.name,term]]).toString()
  return target.href
}
