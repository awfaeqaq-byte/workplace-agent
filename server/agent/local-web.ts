import {setTimeout as wait} from 'node:timers/promises'
import type {Ref,WebEvidence} from '../../shared/chat.ts'
import {localSearchSite,nativeSearch,nativeSearchSite,type WebIntent,type WebTask} from '../../shared/web-intent.ts'
import {sensitive} from '../chat/content.ts'
import {Workspace,localMessage,plain} from './workspace.ts'
import {home,publicAddress} from './network.ts'
import {searchEngine} from './start-page.ts'
import {describePair,readPair,rememberRead,type ReadingList} from './web-comparison.ts'

export const verificationNotice='站点要求人工验证，已暂停。请在浏览器中核对页面，或指定其他公开来源。'
export const unavailableNotice='目标页面暂时不可访问，未能核对网页内容。'
const loginNotice='网站要求登录后才能查看搜索结果，已暂停。没有打开其他推荐内容。'
const noteLogin='小红书要求登录后才能查看笔记，已暂停。未读取笔记正文。'
const noMatchNotice='搜索页显示没有匹配结果。没有打开推荐内容，也没有生成摘要或保存文件。'
// The browser writes this header immediately after the tab position. Do
// not infer a search status from arbitrary body text or link labels.
function searchStatus(snapshot:string){
  return snapshot.match(/^标题 [^\n]*\n网址 [^\n]*\n标签页 \d+\/\d+\n搜索状态 (empty|login)\n/)?.[1]
}
export function pageIssue(snapshot:string){
  const title=snapshot.match(/^标题 ([^\n]*)/u)?.[1]??''
  const url=snapshot.match(/^网址 (https?:\/\/\S+)/m)?.[1]
  const address=url&&URL.canParse(url)?new URL(url):undefined
  const body=(snapshot.split(/\n正文[^\n]*\n/)[1]??'').trim().slice(0,260)
  if(/^(?:[^\s]{0,10}(?:安全验证|访问验证|用户验证|人机验证|验证码|访问异常)|just a moment|captcha\b|verify (?:that )?you)/i.test(title)||
    /^(?:captcha|verify|vcode)\./i.test(address?.hostname??'')||/\/(?:captcha|antispider|verifycode|wappass\/verify)(?:\/|$)/i.test(address?.pathname??'')||
    /(?:请完成(?:下方|以下)?(?:安全|人机)?验证|请(?:输入|填写)验证码|拖动滑块[^\n]{0,10}验证|访问过于频繁|verify you are human)/i.test(body))return verificationNotice
  if(/^(?:Access denied|Forbidden\b|[45]\d\d\b|页面不存在|拒绝访问|访问受限|无法访问此网站)/i.test(title))return unavailableNotice
  if(searchStatus(snapshot)==='login')return loginNotice
  if(address?.origin==='https://www.xiaohongshu.com'&&(
    /^(?:登录\s*[-–·]\s*小红书|小红书\s*[-–·]\s*登录)$/.test(title)||
    /^登录后(?:可|才可|才能)?(?:查看|阅读)(?:完整)?(?:笔记|全文|更多精彩内容)[。！!]?$/m.test(body)))return noteLogin
  return ''
}

type Navigation={text:string;refs:Ref[];question:boolean;empty?:true}
const stopped=(text:string):Navigation=>({text,refs:[],question:true})

// An HTTP 200 and the query echoed in a title do not prove that results
// exist. Require a real visible result heading from the selected search page.
export function navigationResult(intent:WebIntent,snapshot:string):Navigation{
  const issue=pageIssue(snapshot)
  if(issue)return stopped(issue)
  const heading=snapshot.split(/\n正文[^\n]*\n/)[0]
  const raw=heading.match(/^网址 (https?:\/\/\S+)$/m)?.[1]
  const title=plain(heading.match(/^标题 ([^\n]*)$/m)?.[1]??'',125)
  if(!raw||raw===home||!URL.canParse(raw)||title==='正在跳转')return stopped('尚未到达目标页面，请查看本机浏览器。')
  const url=new URL(publicAddress(raw))
  const body=plain(snapshot.split(/\n正文[^\n]*\n/)[1]??'',250)
  const siteSearch=intent.kind==='open'?nativeSearchSite(intent.target):undefined
  const resultTitles=[...heading.matchAll(/^结果标题 (.+)$/gm)].map(m=>plain(m[1],100)).filter(Boolean)
  const site=siteSearch??searchEngine.name
  if(intent.kind==='search'||siteSearch){
    const query=siteSearch?new URL(intent.target).searchParams.get('keyword'):intent.target
    if(!query)return stopped('没有可核对的搜索词，请重新指定。')
    const expected=siteSearch?new URL(intent.target):new URL(searchEngine.url)
    const samePage=siteSearch?nativeSearchSite(url.href)===siteSearch:
      url.origin===expected.origin&&url.pathname===expected.pathname
    const params=url.searchParams.getAll(siteSearch?'keyword':searchEngine.param)
    // Bilibili sometimes removes the query from the address. Only that
    // provider can use its title as a fallback, never a note search.
    const matches=params.length===1&&params[0]===query||
      siteSearch==='B 站'&&!params.length&&title.toLowerCase().includes(query.toLowerCase())
    if(samePage&&params.length===1&&params[0]===query&&searchStatus(snapshot)==='empty')
      return {...stopped(noMatchNotice),empty:true}
    if(siteSearch==='小红书'&&samePage&&matches&&!resultTitles.length)
      return stopped('已请求小红书搜索「'+query+'」，当前页面没有可核对的公开笔记标题。只读浏览器可能无法加载动态内容，不能据此判断没有相关笔记。')
    if(searchStatus(snapshot)||!samePage||!matches||!resultTitles.length)
      return stopped('已请求'+site+'搜索「'+query+'」，但当前页面没有可核对的结果标题。请查看浏览器画面。')
    const items=resultTitles.slice(0,3)
    if(!siteSearch)expected.searchParams.set(searchEngine.param,query)
    return {text:'已在'+site+'搜索「'+query+'」。当前可见的结果有\n'+items.map((t,i)=>(i+1)+'. '+t).join('\n'),
      refs:[{id:'网页 1',title:title||site+'搜索',quote:expected.href+'\n'+items.join(' · ')}],question:false}
  }
  if(searchStatus(snapshot)==='empty')return stopped('搜索页没有可核对的结果。请重新指定站点和搜索词。')
  if(!title||!body||body==='暂未读到可见正文。')return stopped('已导航到 '+url.hostname+'，还没有读到可核对的页面内容。')
  const requested=new URL(intent.target)
  if(url.hostname!==requested.hostname)return stopped('网站跳转到了 '+url.hostname+'。请在本机浏览器核对目标站点。')
  const prefix=intent.siteName?'本机站点目录匹配到 '+url.hostname+'。':''
  return {text:prefix+'已在本机浏览器打开「'+title+'」。',refs:[{id:'网页 1',title,quote:url.href+'\n'+body}],question:false}
}

// A single navigation. If a search starts with a tall placeholder panel,
// inspect up to two more screens without resending the query or clicking.
async function visit(desk:Workspace,intent:WebIntent,lease:Lease,verify:()=>Promise<void>){
  const check=async()=>{
    lease.signal.throwIfAborted()
    await verify()
    lease.signal.throwIfAborted()
  }
  try{
    await check()
    const target=intent.kind==='open'?publicAddress(intent.target):intent.target
    // An explicitly pasted search URL is still a search. Navigate to the
    // exact requested URL, but mere body text cannot certify result titles.
    const expected=intent.kind==='open'?searchAt(target)??intent:intent
    await desk.act({tool:intent.kind,target,value:''},lease.epoch,lease.signal,verify)
    let answer=stopped('网页尚未加载完成，请查看本机浏览器。')
    let snapshot=''
    for(const ms of [280,580,760,1100]){
      await wait(ms,undefined,{signal:lease.signal})
      await check()
      try{snapshot=await desk.inspect(lease.signal)}
      catch(e){
        lease.signal.throwIfAborted()
        if((e as {statusCode?:number}).statusCode||ms===1100)throw e
        continue
      }
      const observed=desk.pageVersion
      await check()
      if(observed!==desk.pageVersion)continue
      answer=navigationResult(expected,snapshot)
      if(!answer.question||searchStatus(snapshot)||pageIssue(snapshot))break
      if(intent.kind==='search'&&(ms===580||ms===760)){
        const raw=snapshot.match(/^网址 (https?:\/\/\S+)$/m)?.[1]
        if(!raw||!URL.canParse(raw))continue
        const current=new URL(raw)
        if(current.origin+current.pathname===searchEngine.url&&current.searchParams.get(searchEngine.param)===intent.target){
          await desk.act({tool:'scroll',target:'down',value:''},lease.epoch,lease.signal,verify)
        }
      }
    }
    return {answer,snapshot}
  }catch(e){
    lease.signal.throwIfAborted()
    if((e as {statusCode?:number}).statusCode)throw e
    const reason=localMessage(e)
    return {answer:stopped('网页操作未完成。'+reason),snapshot:''}
  }
}

type Lease=Awaited<ReturnType<Workspace['acquire']>>
export async function navigateLocal(desk:Workspace,intent:WebIntent,signal:AbortSignal,verify:()=>Promise<void>){
  const {answer}=await visit(desk,intent,await desk.acquire(signal),verify)
  desk.note(answer.question?'未能核对页面':'已核对当前网页',answer.refs[0]?.title??answer.text)
  return answer
}

type ThreadStamp={id:string;previous?:string;turn:string}
type SearchList=ReadingList&{
  results:{title:string;href:string}[];available:number[]
}
type Receipt={
  thread:string;turn:string;epoch:number;pageVersion:number;url:string;list?:SearchList
  compared?:boolean;empty?:true
}
const visibleResults=(desk:Workspace)=>desk.searchResults.slice(0,3).map(({title,href})=>({title,href}))
function availableResults(desk:Workspace){
  return desk.searchResults.slice(0,3).flatMap(({ref,href},i)=>{
    if(!ref||!href||href===home)return []
    try{publicAddress(href);return [i+1]}catch{return []}
  })
}
const noDescription='未读到可用的简介。没有播放或转写视频。'
function pageScope(desk:Workspace,url:string):WebEvidence['scope']{
  const page=new URL(url)
  if(page.origin!=='https://www.bilibili.com'||!page.pathname.startsWith('/video/'))return 'page'
  const text=desk.pageExcerpt
  return text&&text!=='（敏感内容已隐藏）'&&!sensitive(text)?'video':'videoPage'
}
function matchesList(list:SearchList|undefined,desk:Workspace,url:string){
  if(!list||list.source!==desk.documentKey||list.url!==url)return false
  const fresh=visibleResults(desk)
  return fresh.length===list.results.length&&fresh.every((r,i)=>r.title===list.results[i].title&&r.href===list.results[i].href)
}
type Summarize=(evidence:{title:string;text:string},signal:AbortSignal)=>Promise<string>
// The browser context, its handles and the addresses of unselected results
// never enter chat history. A receipt is useful only to the very next turn.
const receipts=new WeakMap<Workspace,Receipt>()
const stale='上一轮网页已变化或不在这次对话中。请先说「重新读取当前页面」或重新搜索，再选择结果。'
const unconfirmed='当前页还没有可以核对的标题和正文，请检查浏览器画面。'
function pageData(snapshot:string){
  const [head,body]=snapshot.split(/\n正文[^\n]*\n/,2)
  const raw=head.match(/^网址 (https?:\/\/\S+)$/m)?.[1]
  const title=plain(head.match(/^标题 (.+)$/m)?.[1]??'',125)
  const text=plain(body??'',1900)
  if(!raw||raw===home||!title||title==='正在跳转'||!text||text==='暂未读到可见正文。')return
  return {url:publicAddress(raw),title,text}
}
function searchAt(url:string):WebIntent|undefined{
  const parsed=new URL(url)
  const base=parsed.origin+parsed.pathname
  if(base===searchEngine.url&&parsed.searchParams.get(searchEngine.param))
    return {kind:'search',target:parsed.searchParams.get(searchEngine.param)!}
  const site=nativeSearchSite(url),term=parsed.searchParams.get('keyword')
  if(site&&term)return nativeSearch(site,term)
}
function matchesDestination(requested:string,actual:string){
  const link=new URL(requested),arrived=new URL(actual)
  if(link.origin===arrived.origin&&link.pathname===arrived.pathname)return true
  // These engines expose a redirect link, not the destination itself.
  // The existing network guard processes every Location separately.
  return link.origin===new URL(searchEngine.url).origin&&link.pathname==='/link'&&arrived.origin!==link.origin
}

export async function browseLocal(desk:Workspace,task:WebTask,signal:AbortSignal,verify:()=>Promise<void>,
  thread:ThreadStamp,summarize?:Summarize):Promise<Navigation>{
  const prior=receipts.get(desk)
  receipts.delete(desk)
  const lease=await desk.acquire(signal)
  let snapshot='',refs:Ref[]=[],answer=''
  let list:SearchList|undefined,result=task.result
  let scene:number|undefined
  let scope:WebEvidence['scope']='unread'
  // Choices are advisory. The next turn must still pass the original tab,
  // document, result order, URL and account checks before any navigation.
  const evidence=(state:WebEvidence['state']):WebEvidence=>{
    const web:WebEvidence={state,scope}
    if(task.compare&&state!=='verified')web.comparisonQuestion=true
    if(!list||!['verified','choose'].includes(state))return web
    if(scope==='results'&&list.source===desk.documentKey)web.available=availableResults(desk)
    else if(list.selected&&list.source!==desk.documentKey){
      web.canReturn=true
      if(list.available.includes(list.selected+1))web.next=list.selected+1
    }
    if(list.selected)web.selected=list.selected
    if(list.reads?.length===2&&Array.isArray(readPair(list,desk)))web.canCompare=true
    return web
  }
  const remember=(url:string,compared=false)=>{
    if(scene!==undefined)receipts.set(desk,{thread:thread.id,turn:thread.turn,epoch:lease.epoch,pageVersion:scene,url,list,compared})
  }
  const review=async()=>{
    lease.signal.throwIfAborted()
    await verify()
    lease.signal.throwIfAborted()
    if(scene!==undefined&&scene!==desk.pageVersion)throw Error(stale)
  }
  const pause=(reason:string,state:WebEvidence['state']='incomplete'):Navigation=>{
    const status=reason.includes(verificationNotice)?'verification':reason.includes(loginNotice)||reason.includes(noteLogin)?'login':reason===stale?'changed':state
    desk.note('需要核对网页',reason,evidence(status))
    return {text:reason,refs,question:true}
  }
  const emptyResults=(url:string):Navigation=>{
    const searchSite=localSearchSite(url)
    // This receipt permits only an explicit query correction on the same
    // search page. It contains no ranks, selected tabs or previous readings.
    if(searchSite&&scene!==undefined)receipts.set(desk,{thread:thread.id,turn:thread.turn,
      epoch:lease.epoch,pageVersion:scene,url,empty:true})
    desk.note('搜索没有匹配结果',noMatchNotice,{state:'empty',scope:'results',searchSite})
    return stopped(noMatchNotice)
  }
  const read=async()=>{
    await review()
    snapshot=await desk.inspect(lease.signal)
    const observed=desk.pageVersion
    await review()
    if(observed!==desk.pageVersion)throw Error(stale)
  }
  try{
    await review()
    let navigation=task.intent
    if(!navigation){
      const valid=prior&&prior.thread===thread.id&&prior.turn===thread.previous&&prior.epoch===lease.epoch&&prior.pageVersion===desk.pageVersion
      if(!task.current&&!valid)return pause(stale)
      scene=desk.pageVersion
      await read()
      if(pageIssue(snapshot))return pause(pageIssue(snapshot))
      const current=pageData(snapshot)
      if(!task.current&&(!prior||current?.url!==prior.url))return pause(stale)
      if(!task.refine&&searchStatus(snapshot)==='empty'){
        const search=current&&searchAt(current.url)
        if(current&&search&&navigationResult(search,snapshot).empty)return emptyResults(current.url)
        return pause(noMatchNotice,'empty')
      }
      if(!task.current&&!task.refine&&prior?.empty)return pause(stale)
      if(valid&&current?.url===prior.url)list=prior.list
      // A bare “summarize” following a comparison cannot silently send the
      // pair, or substitute the active tab for the two requested sources.
      const ambiguousSummary=prior?.compared&&task.summarize&&!task.current&&!task.result&&
        !task.returnResults&&!task.nextResult&&!task.scroll&&!task.refine
      if(task.compare||ambiguousSummary){
        if(!current||!list)return pause('请先从同一批搜索结果里打开两条，读到网页正文或视频简介后再对比。')
        const onList=desk.documentKey===list.source
        if(onList&&!matchesList(list,desk,current.url))return pause(stale)
        const pair=readPair(list,desk)
        if(pair==='changed')return pause('原列表或已读页面已关闭、变更或过期。请重新搜索并读取两条，再进行对比。','changed')
        scope=onList?'results':pageScope(desk,current.url)
        remember(current.url,true)
        if(task.compare!=='recent'||pair==='missing'){
          refs=[{id:'当前页',title:current.title,quote:current.url}]
          return pause(task.compare!=='recent'?'本机对照不会发送两页资料、生成摘要或保存文件。可单独说「对比刚才看的两条」。只总结眼前一页时，请明确说「总结当前页面」。':
            '还没有读到同一批搜索中两个不同页面的正文或视频简介。请先打开并读取另一条，搜索标题不计入对照。','choose')
        }
        const output=describePair(pair)
        desk.note('已并排核对两条已读内容','仅使用本机已读片段，没有重新导航或调用模型。',
          {...evidence('verified'),comparison:output.comparison})
        return {text:output.text,refs:output.refs,question:false}
      }
      if(task.refine){
        const site=current&&localSearchSite(current.url)
        if(!site)return pause('当前站点不支持直接续搜。请说「在小红书搜…」「在 B 站搜…」或「用百度搜…」。')
        list=undefined
        navigation=site==='百度'?{kind:'search',target:task.refine}:nativeSearch(site,task.refine)
      }else if(task.chooseAnother||task.nextResult||task.returnResults||result){
        if(!list||!current)return pause('上一轮没有可以返回的搜索列表。请先搜索，再指定第几条。')
        const onList=desk.documentKey===list.source
        if(onList&&!matchesList(list,desk,current.url))return pause(stale)
        const selected=list.selected
        if(task.chooseAnother||task.nextResult){
          if(!selected||selected>=list.results.length||task.chooseAnother){
            // A clarification is not permission to click. Retain the last
            // selection only across this verified, read-only turn.
            remember(current.url)
            const quote=onList?list.results.map(r=>r.title).join(' · '):current.text
            refs=[{id:'网页 1',title:current.title,quote:current.url+'\n'+plain(quote,220)}]
            scope=onList?'results':pageScope(desk,current.url)
            if(!selected)return pause('要查看哪一条？请明确说「打开第一条」或其他可见序号。','choose')
            if(selected>=list.results.length)return pause('已是上次列表中最后一条可选结果。可以说「返回搜索结果」或重新搜索。','choose')
            return pause('刚才查看的是第 '+selected+' 条。要打开第 '+(selected+1)+' 条吗？请说「看下一条」，也可以指定其他序号。','choose')
          }
          result=selected+1
        }
        if(!onList){
          if(result===selected&&result&&!task.returnResults){
            // The requested page is already in front. Read it in place.
            result=undefined
          }else{
            await review()
            await desk.act({tool:'back',target:'',value:'',resultSource:list.source},lease.epoch,lease.signal,review)
            scene=desk.pageVersion
            await read()
            if(pageIssue(snapshot))return pause(pageIssue(snapshot))
            const returned=pageData(snapshot)
            if(returned?.url===list.url&&desk.documentKey===list.source&&searchStatus(snapshot)==='empty')return emptyResults(returned.url)
            if(!returned||!matchesList(list,desk,returned.url))return pause(stale)
            desk.note('已回到原搜索列表','已核对可见标题、链接和顺序，没有重新提交查询。')
          }
        }
      }
    }
    if(navigation){
      const visitResult=await visit(desk,navigation,lease,verify)
      if(visitResult.answer.empty){
        const current=pageData(visitResult.snapshot)
        scene=desk.pageVersion
        if(current)return emptyResults(current.url)
      }
      if(visitResult.answer.question)return pause(visitResult.answer.text)
      snapshot=visitResult.snapshot
      refs=visitResult.answer.refs
      answer=visitResult.answer.text
      scene=desk.pageVersion
      if(task.result||task.scroll)desk.note('已核对当前网页',refs[0]?.title)
    }
    const issue=pageIssue(snapshot)
    if(issue)return pause(issue)
    if(task.scroll){
      await review()
      await desk.act({tool:'scroll',target:task.scroll,value:''},lease.epoch,lease.signal,verify)
      scene=desk.pageVersion
      await read()
      if(pageIssue(snapshot))return pause(pageIssue(snapshot))
      answer=''
      refs=[]
    }
    let page=pageData(snapshot)
    if(!page)return pause(unconfirmed)
    const search=searchAt(page.url)
    if(search&&(!answer||navigation?.kind==='open'&&!searchAt(navigation.target))){
      const found=navigationResult(search,snapshot)
      if(found.empty)return emptyResults(page.url)
      if(found.question){refs=[];return pause(found.text)}
      refs=found.refs
      answer=found.text.replace(/^已在.+?搜索「.+?」。/,'')
    }
    if(task.view==='results'&&!search)return pause('当前页面没有可核对的搜索结果。请先指定站点和搜索词。')
    if(search&&desk.documentKey){
      const carried=matchesList(list,desk,page.url)?list:undefined
      list={source:desk.documentKey,url:page.url,results:visibleResults(desk),selected:carried?.selected,
        available:availableResults(desk),reads:carried?.reads}
      scope='results'
      if(task.returnResults&&!result)answer='已核对刚才的搜索列表。\n'+answer
    }
    if(result){
      if(!search)return pause('当前不是已核对的搜索结果页。请先搜索，再选择结果。')
      const index=result-1
      const link=desk.searchResults[index]
      if(!link?.ref||!link.href)return pause('未找到第 '+result+' 条结果对应的可用公开链接。请查看当前结果，或接管后选择。')
      if(!list||!matchesList(list,desk,page.url))return pause(stale)
      const destination=publicAddress(link.href)
      await review()
      desk.note('核对第 '+result+' 条结果',link.title)
      await desk.act({tool:'click',target:link.ref,value:'',resultSource:list.source},lease.epoch,lease.signal,review)
      // A popup can still be committing its document. Only observe during
      // this grace period. Never repeat the click or infer success from it.
      scene=undefined
      const source=page.url
      page=undefined
      // A new tab may still be blank while the network layer is selecting
      // a reachable address. Keep observing for its document timeout. Do not
      // repeat a click, a navigation, or a search, even after a read fails.
      const started=Date.now(),until=started+16_000
      let delayed=false
      for(let attempt=0;Date.now()<until;attempt++){
        await wait(Math.min([140,320,720][attempt]??1200,Math.max(0,until-Date.now())),undefined,{signal:lease.signal})
        if(!delayed&&Date.now()-started>=2600){
          delayed=true
          desk.note('等待结果页面载入','已点击一次，正在核对目标地址与可见文字。')
        }
        try{await read()}
        catch(e){
          lease.signal.throwIfAborted()
          if(!(e instanceof Error&&e.message==='暂时无法读取页面，请等待网页载入。'))throw e
          continue
        }
        if(pageIssue(snapshot))return pause('已核对第 '+result+' 条搜索结果，目标页面暂时无法读取。'+pageIssue(snapshot))
        const next=pageData(snapshot)
        if(!next||next.url===source)continue
        if(!matchesDestination(destination,next.url))return pause('链接跳转到了其他页面，已暂停。请确认浏览器中的目标地址。')
        if(searchStatus(snapshot)==='empty')return pause(noMatchNotice,'empty')
        if(searchAt(next.url))return pause('这条链接打开了另一个搜索列表。请先重新读取当前页面，核对新列表。')
        page=next
        break
      }
      if(!page)return pause('已尝试打开第 '+result+' 条结果，但没有核对到新的页面。请查看浏览器画面。')
      scene=desk.pageVersion
      list.selected=result
      answer='已打开第 '+result+' 条「'+link.title+'」。'
      desk.note('已核对结果页面',page.title)
    }
    await review()
    // An early render can already show recommendations but no introduction.
    // Never quote those as video content, including in refs or text exports.
    if(pageScope(desk,page.url)==='videoPage'){
      const currentUrl=page.url
      refs=refs.filter(ref=>!ref.quote.startsWith(currentUrl+'\n'))
      if(task.view!=='title'&&(result||task.view==='text'||task.summarize||task.file||task.scroll)){
        for(const delay of [200,500,800]){
          await wait(delay,undefined,{signal:lease.signal})
          await read()
          const issue=pageIssue(snapshot)
          if(issue)return pause(issue)
          const fresh=pageData(snapshot)
          if(!fresh||fresh.url!==currentUrl)return pause(stale)
          page=fresh
          if(pageScope(desk,fresh.url)==='video')break
        }
      }
    }
    const listing=search&&!result
    scope=listing?'results':pageScope(desk,page.url)
    if(scope==='videoPage')page.text=noDescription
    else if(desk.pageExcerpt&&!listing){
      page.text=plain(desk.pageExcerpt,1900)
      const reference=refs.find(ref=>ref.quote.startsWith(page!.url+'\n'))
      if(reference)reference.quote=page.url+'\n'+plain(page.text,260)
    }
    if(!refs.some(ref=>ref.quote.startsWith(page.url+'\n'))&&(!search||result)){
      refs.push({id:'网页 '+(refs.length+1),title:page.title,quote:page.url+'\n'+plain(page.text,260)})
    }
    const text=listing?visibleResults(desk).map((r,i)=>(i+1)+'. '+r.title).join('\n'):page.text
    const detail='标题　'+page.title+(scope==='videoPage'?'\n':scope==='video'?'\n可见视频简介\n':'\n当前可见内容\n')+text
    if(task.view==='title')answer='标题　'+page.title
    else if(!listing&&(!answer||task.view==='text'||task.scroll||result))
      answer=(result?answer+'\n':'')+detail
    if(task.summarize){
      if(scope==='videoPage')return pause('已核对视频页，未读到可用的简介。请先让简介出现在画面内，再读取当前页面。没有播放或转写视频。')
      if(!summarize)return pause('已经读取页面，暂时无法生成摘要。')
      desk.note('整理当前可见内容','仅使用已核对的标题和可见文字。')
      const summary=await summarize({title:page.title,text},lease.signal).then(value=>value.trim(),()=>undefined)
      await review()
      if(!summary||sensitive(summary))return pause('已读取页面，暂时无法生成可核对的摘要。可查看下方网页依据，或稍后重新总结当前页。')
      answer=(listing?'根据'+(nativeSearchSite(page.url)??'')+'当前可见的搜索标题整理':scope==='video'?'根据当前可见的视频简介整理，未播放或转写视频':
        '根据「'+page.title+'」当前可见内容整理')+'\n'+summary.slice(0,2400).toWellFormed()
    }
    if(task.file){
      if(scope==='videoPage'&&task.view!=='title')return pause(noDescription+'没有保存内容。')
      if(desk.browserOnly)return pause('页面已读取。本机临时浏览器不支持新建文件，未保存。')
      const output=(task.summarize||listing||task.view==='title'?answer:detail)+'\n\n来源　'+page.url
      await review()
      const written=await desk.act({tool:'write_file',target:task.file,value:output},lease.epoch,lease.signal,verify)
      await review()
      answer+='\n\n'+written
    }
    if(list?.selected&&!listing&&task.view!=='title'&&!searchAt(page.url)&&(scope==='video'||scope==='page'))
      rememberRead(list,desk,page,scope==='video'?'video':'article')
    remember(page.url)
    desk.note('已核对网页内容',page.title,evidence('verified'))
    return {text:answer,refs,question:false}
  }catch(e){
    signal.throwIfAborted()
    if(lease.signal.aborted){
      // The owner may have already completed an in-flight operation. Re-read
      // after release, never replay a click, navigation, summary or file save.
      const renewed=await desk.acquire(signal)
      await verify()
      renewed.signal.throwIfAborted()
      const visible=await desk.inspect(renewed.signal).catch(()=>undefined)
      const pageVersion=desk.pageVersion
      await verify()
      renewed.signal.throwIfAborted()
      const issue=visible&&pageIssue(visible)
      // A read-only goal can already be satisfied by the page the user
      // handed back. Match the entire requested URL, never only the host.
      if(visible&&!issue&&pageVersion!==undefined&&pageVersion===desk.pageVersion&&
        task.intent?.kind==='open'&&!task.result&&!task.summarize&&!task.file&&!task.scroll&&task.view!=='results'){
        const requested=task.intent.target
        const arrived=visible.split('\n',2)[1]
        if(arrived==='网址 '+requested&&!searchAt(requested)){
          const page=pageData(visible)
          if(page){
            const body=pageScope(desk,page.url)==='videoPage'?noDescription:plain(desk.pageExcerpt||page.text,1900)
            receipts.set(desk,{thread:thread.id,turn:thread.turn,epoch:renewed.epoch,pageVersion,url:page.url})
            desk.note('已重新读取你交还的目标网页',page.title,{scope:pageScope(desk,page.url),state:'verified'})
            return {text:'已核对你交还的目标页面「'+page.title+'」。'+(task.view==='text'?'\n当前可见内容\n'+body:''),
              refs:[{id:'网页 1',title:page.title,quote:page.url+'\n'+plain(body,260)}],question:false}
          }
        }
      }
      return pause('你接管后已交还。'+(issue||(!visible?'当前页面暂时无法读取。':'已重新读取当前页面。'))+
        '剩余步骤已暂停。请核对现场后再继续，已经发出的操作不会自动重复。','changed')
    }
    if((e as {statusCode?:number}).statusCode)throw e
    return pause('网页任务未完成。'+localMessage(e))
  }
}
