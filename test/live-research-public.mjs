// Opt-in smoke test against public websites. Only generic topics, no user
// documents, credentials, local fleet data or host exceptions. Run separately
// from the deterministic offline contract tests.
import {mkdir,writeFile} from 'node:fs/promises'
import {investigateLive} from '../server/live/investigate.ts'
import {network} from '../server/live/sources.ts'
import assert from 'node:assert/strict'

if(process.env.NEXUS_RESEARCH_PUBLIC!=='1')throw Error('Set NEXUS_RESEARCH_PUBLIC=1 to opt into real requests.')
const out='.local/research-check'
await mkdir(out,{recursive:true})
process.env.NEXUS_LIVE_MODEL='0'
const provider=process.argv[2]==='brave'?'brave':'bing'
const subject=process.argv[3]==='equipment'?'UR5e':process.argv[3]==='python'?'Python 3':'人民币汇率'
const topic=subject==='UR5e'?'equipment':'public'
const today=new Date().toISOString()
const grant={confirmed:true,topic,subject,provider,budget:8,domains:[]}
const task={id:crypto.randomUUID(),goal:'了解公开动态',notes:'',query:'',urls:[],everyMinutes:60,createdAt:today,
  status:'active',rev:1,runs:[],nextAt:null,research:grant}
const requests=[]
const net={...network,read:async(...args)=>{
  assert.equal(args[2],'GET')
  const item={url:args[0].href}
  requests.push(item)
  try{
    const response=await network.read(...args)
    item.status=response.status
    item.bytes=response.body.length
    return response
  }catch(err){
    item.failure=err.code||err.name
    throw err
  }
}}
const report=await investigateLive(task,AbortSignal.timeout(45_000),net)
assert.ok(report.research.requests<=grant.budget)
assert.ok(requests.length<=report.research.requests)
const result={today,grant,requests,research:report.research,links:report.evidence.map(d=>({url:d.url,title:d.title,digest:d.digest}))}
await writeFile(out+'/'+provider+'-'+subject.replaceAll(' ','-')+'.json',JSON.stringify(result,null,2))
console.log(JSON.stringify({status:report.research.status,requests:report.research.requests,links:result.links.map(d=>d.title),
  detail:report.research.steps.map(s=>[s.target,s.detail])},null,2))
if(!result.links.length)process.exitCode=2
