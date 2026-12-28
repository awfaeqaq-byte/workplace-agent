import {createHash} from 'node:crypto'
import type {LiveJob,LiveRun,LiveEvidence} from '../../shared/live.ts'
import {policyLabels,policyStages} from '../../shared/policy.ts'
import {runRules} from '../../shared/monitor.mjs'
import {comparePolicy,fingerprint} from './policy-compare.ts'
import {localInput} from './feed.ts'
import {network,readPage,safeURL,type Network} from './sources.ts'
import {runResearch} from './research.ts'
import {decideFollowUp} from './decisions.ts'
import {sensitive} from '../chat/content.ts'

const evidence=(title:string,excerpt:string,at:string,url=''):LiveEvidence=>({
  title,excerpt,at,url,digest:createHash('sha256').update([title,excerpt].join('\n')).digest('hex')
})

// Only the nominated primary text can supply obligations. Optional search
// results are disconfirming leads, never an alternative rule text.
export async function investigatePolicy(job:LiveJob,signal:AbortSignal,net:Network=network):Promise<LiveRun>{
  signal.throwIfAborted()
  const input=job.policy!
  const at=new Date().toISOString()
  const old=job.runs[0]
  const {text:internal,feedVersion}=await localInput(job,signal)
  signal.throwIfAborted()
  if(!internal.trim()||sensitive(internal))throw Error('请先检查本部门制度是否完整、可读。')
  const report:LiveRun={at,feedVersion,goal:job.goal,summary:'',findings:[],next:[],changes:[],
    evidence:[evidence('本部门制度'+(job.feed?' · 本机文件':''),internal,at)],
    metrics:[],warnings:[],trace:['仅在当前岗位比对制度。制度和职责原话没有作为搜索词。'],reused:false,
    steps:['读取本部门制度','核对政策版本','定位条款']}
  if(input.text){
    report.evidence.push(evidence('本人粘贴的政策原文',input.text,at))
    report.trace.push('按粘贴的版本核对，未自动验证发布单位。')
  }else{
    try{
      const {url,page}=await readPage({url:safeURL(job.urls[0]),kind:'指定来源'},signal,net,()=>true)
      signal.throwIfAborted()
      const text=page.body.split(/\r?\n/).map(x=>x.trim()).filter(Boolean).join('\n')
      if(!text||text.length>30_000||sensitive(text)||sensitive(page.title)||/人机验证|captcha|页面不存在|请登录|访问受限/i.test(page.title+text.slice(0,90)))
        throw Error('未取得完整可用的政策正文，勿用截断内容判断缺项。请核对原站或手工粘贴。')
      report.evidence.push(evidence(page.title.slice(0,110)||'指定的公开原文',text,at,url.href))
      report.trace.push('仅重读指定的政策来源 '+url.hostname+'。保留可读全文和内容指纹。')
    }catch(e){
      signal.throwIfAborted()
      report.warnings.push(e instanceof Error&&/^[\u4e00-\u9fff]/.test(e.message)&&!e.message.includes('://')?
        e.message:'公开原文连接失败，请核实来源。')
    }
  }
  if(job.research?.topic==='public'&&report.evidence.length>1){
    await runResearch(job,report,signal,net)
    report.steps?.push('查询反证')
  }
  signal.throwIfAborted()
  const p=comparePolicy(input,report.evidence,at,old)
  report.policy=p
  const same=old?.policy?.version===p.version&&old.goal===job.goal
  const priority=p.clauses.filter(c=>c.state!=='similar')
  const references=[...priority,...p.clauses.filter(c=>c.state==='similar')].slice(0,4)
  report.findings.unshift(...references.map(c=>'[2] '+c.source.ref+' · '+c.topic+' · '+policyLabels[c.state]+'。'+c.reason))
  report.summary='政策与制度核查 · '+policyStages[p.stage]+'。'+(p.stage==='unavailable'?
    '暂停沿用旧版结论，本轮没有判定缺项。':'定位 '+p.clauses.length+' 项文字要求，'+priority.length+' 项需重点核实。')
  if(same)report.summary+=' 版本未变化。'
  report.changes.push(...p.changed)
  report.trace.push('按条文编号及行号保留原句。比较对象、动作先后、禁止或允许、同单位期限与数值。')
  report.trace.push('当前比对版本 '+p.version+'。原文、制度、适用范围或生效阶段改变后，需按新版本人工复核。')
  report.next.push(p.stage==='draft'?'等正式发布后再核对适用范围和生效时间。请勿据草案直接改制度。':
    ['withdrawn','unavailable','expired'].includes(p.stage)?'请先找到最新有效版本，再复核制度。':'由有权岗位核对发布方、适用范围、日期和例外。')
  if(p.clauses.length)report.next.push('记录所核实的原件与办理依据。测试截图、发布记录和上线后复验分别留证。')
  if(priority.length||p.stage!=='dated'||p.limitations.length||p.changed.length||p.counter.length){
    report.signal=fingerprint(['policy',job.goal,p.version])
    if(old?.signal&&old?.policy?.version!==p.version)report.replaces=old.signal
    if(!same)report.attention={at,text:report.summary}
  }
  if(p.stage==='unavailable'&&!report.warnings.length)report.warnings.push('没有读到政策正文。')
  if(p.stage==='upcoming')report.steps?.push('到生效日复查')
  if(p.stage==='dated'&&p.validThrough)report.steps?.push('有效期届满复查')
  report.steps?.push('待人工复核')
  decideFollowUp(job,report,runRules('',{fields:[],terms:[]}),same)
  signal.throwIfAborted()
  return report
}
