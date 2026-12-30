import {resolve} from 'node:path'
import type {Pool} from 'pg'
import type {ChatGrant,Engine,Ref} from '../../shared/chat.ts'
import {fail,scoped,type Context} from '../store.ts'
import {liveModelSource,type AgencyLiveOptions} from '../agency/live/http.ts'
import type {Model} from '../agency/live/types.ts'
import type {AgencyRuntime} from '../agency/runtime.ts'
import {presentationFor,skipRecall} from '../companion/derive.ts'
import {pinOf,presentationReader,snapshot} from '../companion/store.ts'
import {engineStatus} from './interactive.ts'

export type HomeModel=Model & {runtime:AgencyRuntime}
export type HomeSession={
  files?:ChatGrant['files']
  model:HomeModel
  verify:()=>void
  style?:{labels:string[];refs:Ref[];pin:string}
  onTrace?:AgencyLiveOptions['onTrace']
}

// Default to the shared planner for the original personal workspace. Other
// profiles (including isolated fixtures) opt in explicitly. Never redirect a
// team device, public deployment or a configured Codex session to a new host.
export function homeEnabled(s:Context){
  const flag=process.env.NEXUS_DSH_CHAT
  return !s.device&&!process.env.NEXUS_PUBLIC_ORIGIN&&!process.env.NEXUS_PUBLIC_PROXY&&
    !process.env.NEXUS_WORKER_ID&&process.env.NEXUS_CODEX_CHAT!=='1'&&
    (flag==='1'||flag===undefined&&resolve(process.env.NEXUS_DATA_DIR??'.local/dev')===resolve('.local/dev'))
}

export function homeService(pool:Pool,options?:AgencyLiveOptions){
  const current=liveModelSource(options)
  const style=(s:Context)=>scoped(pool,s,'companion-'+s.actor,async c=>(await presentationReader(c,s))())
  async function status(s:Context):Promise<Engine>{
    const model=current()
    const computer=engineStatus()
    if(!model?.runtime)return {provider:'agency',model:'Nexus · DSH',computer,state:'missing',
      detail:'请检查工作台上级目录 .env 中的个人助理模型、服务地址和密钥。'}
    return {provider:'agency',model:'Nexus · DSH',profile:model.profile,state:'ready',computer,
      detail:model.title,presentation:await style(s)}
  }
  async function authorize(s:Context,grant:ChatGrant|undefined,text:string):Promise<HomeSession>{
    const driver=current()
    if(!grant||!homeEnabled(s)||!driver?.runtime||grant.profile!==driver.profile)
      fail(409,'助理配置已变化，请刷新页面，确认模型后再发送。')
    const model=driver as HomeModel
    const verify=()=>{
      if(!homeEnabled(s)||current()?.profile!==model.profile)fail(409,'模型服务已变更，请核对后重试。')
    }
    const presentationPin=grant.presentationPin
    const approved=presentationPin?await scoped(pool,s,'companion-'+s.actor,async c=>{
      const {book}=await snapshot(c,s,undefined,false,'memory')
      const selected=(await presentationReader(c,s))()
      if(!selected||skipRecall(text)||selected.pin!==presentationPin)fail(409,'本轮偏好不可用，请重新核对。')
      const active=presentationFor(book,Date.now())
      if(!active.length||active.map(p=>p.label).join()!==selected.labels.join())fail(409,'表达偏好已变化，请重新选择。')
      return {labels:selected.labels,pin:pinOf(s,book),refs:active.map(({entry,label})=>({
        id:'personal-'+entry.id,title:'本次授权 · 表达偏好',quote:label}))}
    }):undefined
    return {model,verify,style:approved,files:grant.files,onTrace:options?.onTrace}
  }
  return {status,authorize}
}
