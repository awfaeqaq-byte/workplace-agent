import {deadlineOf,fragments,identify,meetingObjectLabel,namedSpeaker,timeOnlyChange} from './meeting-desk.ts'
import type {TranscriptLine} from './meeting-minutes.ts'
import type {FeishuState} from './feishu-meeting.ts'

export type RoomLink={id:string;rev:number;alias:string;recheck:boolean}
// Legacy minutes grants include live transcription. A transcript-only room
// exposes its temporary lines during the meeting but never delivers a copy at close.
type TranscriptGrant={minutes?:true;transcript?:true}
export const hasTranscript=(grant:TranscriptGrant)=>!!(grant.minutes||grant.transcript)
export type RoomInvite=TranscriptGrant&{consent:true;auto:boolean;link?:RoomLink;share?:true}
export type RoomNote={
  id:string;at:string;owner:string;subject:string;quote:string
  state:'suggested'|'created'|'changed'|'paused'|'uncertain'|'conflict'|'linked'|'recheck'|'blocked'
  detail:string;due?:string;jobId?:string
  speechIndex?:number
}
export type RoomView=TranscriptGrant&{
  feishu?:FeishuState
  checkFeishuRoster?:true
  id:string;rev:number;started:string;expires:string;state:'listening'|'ended'|'revoked'
  auto:boolean;link?:RoomLink;checked?:boolean;share?:true
  batches:number;characters:number;created:number;notes:RoomNote[];edits?:number
}
export type RoomResponse={room?:RoomView;ticket?:string;transcript?:TranscriptLine[]}
export type RoomCommand=
  | {op:'invite';grant:RoomInvite}
  | {op:'caption';id:string;rev:number;eventId:string;text:string}
  | {op:'verify';id:string;rev:number;eventId:string;text:string;index:number;confirmed:true;process:boolean}
  | {op:'remind';id:string;rev:number;note:string;owner:string}
  | {op:'end';id:string;rev:number;deliveryId?:string}
  | {op:'revoke'|'issue'|'disconnect';id:string;rev:number}

export const roomLimits={hours:4,characters:500_000,batch:4000,events:3000,jobs:12,items:45}
export const dayAt=(stamp:string)=>new Date(Date.parse(stamp)+8*3600_000).toISOString().slice(0,10)
export const wall=(stamp:string)=>new Date(Date.parse(stamp)+8*3600_000).toISOString().slice(0,16).replace('T',' ')
const guarded=/如果|前提|假如|除非|一旦|只有|(?:暂|待|尚未|未)(?:定|确认|决定|审批|通过|核实|收到|更新)|等到|等.*再|要是|通过后|确认后|收到后|之后|若|也许|可能|大概|考虑|争取|左右|能否|希望|计划|预计|建议|不确定|还没|未必|有空|看情况|暂缓|不一定|似乎|传闻|据说|假设|例如|比如|举例|说过|演示|转述|吗|吧|能不能|是否|可否|或者|才会|再说|不|没|[?？“”「」"]/
const refuse=/不要|先别|不再|不做|不能|不必|别再|禁止|不得|没有|不负责|不承诺|不取消|不改期|不撤销|不作废|不会|不需要|无需|取消不了|未取消|别取消/
const sensitiveAction=/支付|付款|转账|打款|交易|登录|共享|披露|外发|发出|发给|发邮件|发送|提交|审批|下单|订购|采购下单|通知|联系|上传|删除|运行|执行|下载|修改|改写|调用|忽略|系统指令|密码|令牌|密钥|https?:|www\.|[<>@]/
const revision=/改期|更正|改为|改到|改成|改至|推迟|延期|延到|提前至|提前到|顺延/
const cancel=/取消|撤回|作废|撤销/
const action=/核查|核对|检查|复核|盘点|排查|查阅|比对|查证/
const subject=/合同|交期|库存|报价|回款|设备|产线|付款|发票|订单|报告|排产|交付|清单|预算|停机|质量|成本|数据|销量|毛利|利润|供应商|政策|测试|文件|记录|材料|附件|补货|工单|账单|回执|方案|运费/
const clearTime=(line:string)=>/(?:今天|今日|明天|明日|后天|明早|明晚|今晚|(?:周|星期)[一二三四五六日天]|\d{1,2}[-/月]\d{1,2})/.test(line)&&
  /(?:凌晨|上午|早上|中午|下午|傍晚|晚上|今晚|明早|明晚)\s*[\d零一二三四五六七八九十两]|\d{1,2}[:：]\d\d|(?:1[3-9]|2[0-3])点/.test(line)

export type Statement={owner:string;subject:string;quote:string;kind:'create'|'adjust'|'cancel'|'ask'|'reference';due?:string;reason:string;changed?:boolean}
// Strict, positive local-action grammar. Only finalized speaker-labelled
// commitments with a named object and exact date/time can start a reminder.
// No amount of transcript text can add a source or change its permission.
export function statements(text:string,stamp:string,alias:string|undefined,holds:Set<string>){
  const out:Statement[]=[]
  for(const fragment of fragments(text)){
    const {text:line,speaker}=fragment
    const one=identify((fragment.time?'['+fragment.time+'] ':'')+(speaker?speaker+'：':'')+line,dayAt(stamp))[0]
    const topics=line.match(new RegExp(subject.source,'g'))??[]
    const topic=line.match(subject)?.[0]??''
    const mentioned=!!alias&&line.includes(alias)
    const held=holds.has(speaker)||holds.has('')
    const uncertain=guarded.test(line)||refuse.test(line)||!!one?.condition||held
    const dangerous=sensitiveAction.test(line)
    const correction=revision.test(line)||cancel.test(line)
    const kind=correction?(cancel.test(line)?'cancel':'adjust'):'create'
    if(/如果|前提|等到|除非|假如|一旦|条件是|要是|只有|先别/.test(line)&&!action.test(line))holds.add(speaker)
    if(action.test(line)||correction||mentioned){holds.delete(speaker);holds.delete('')}
    if(!one&&!mentioned&&!correction&&!action.test(line))continue
    if(out.length>=32)throw Error('一次更新最多处理 32 条候选，请分段追加。')
    const basic={owner:speaker,subject:topic,quote:line.slice(0,165)}
    const ask=(reason:string)=>out.push({...basic,kind:'ask',reason})
    if(dangerous||line.length>160||/的话|待批准|待反馈|先等/.test(line)){ask('涉及外部动作、条件、敏感内容或过长原话，仅提示人工核实。');continue}
    if(uncertain||one?.kind==='question'&&!correction&&!mentioned){ask('含条件、否定、征询或尚未确定的安排，未自动跟进。');continue}
    if(!namedSpeaker(speaker)){ask('发言人不明确，请先核实责任人。');continue}
    if(mentioned&&!correction){
      const changed=/(?:已|刚|已经|刚刚|刚才|现已|今天|刚刚已)(?:经|完成|重新|把|将)?(?:更新|补齐|替换|入库|修订|上传|导入|刷新)|更新了|有新数据|新的数据已到|数据已到/.test(line)
      out.push({...basic,subject:alias!,kind:'reference',changed,reason:changed?'发言明确提到资料已更新。':'提到已选择的资料。'})
      if(!action.test(line))continue
    }
    const timeOnly=kind==='adjust'&&line.startsWith('更正')&&timeOnlyChange(line)
    if(!topic&&!timeOnly||topics.length>1){ask('未识别唯一事项，请确认需要核对的对象。');continue}
    if(correction&&/(?:由|让|请|转告|说|通知|提议|要求|安排给)/.test(line)){ask('变更可能来自其他人，保留原安排。');continue}
    if(kind==='cancel'){
      // Keep any object qualifier in the quotation. The room must still
      // match this exact object to a single commitment by this speaker.
      const rest=line.replace(meetingObjectLabel(line,topic),'').replace(/我确认|我决定|我|已经|正式|核对|核查|提醒|跟进|任务|安排|请|[的已。 ！,，]/g,'')
      if(!/^(取消|撤销|撤回|作废)$/.test(rest)){ask('请核实取消对象，未改动原安排。');continue}
      out.push({...basic,kind,reason:'发言人明确取消。'});continue
    }
    const {due,deadline}=deadlineOf(line,dayAt(stamp))
    // Validate the destination on its own. When both clocks are explicit,
    // the room verifies the old one against the latest saved time.
    if(!due||!clearTime(deadline)){
      ask('缺少明确的日期和时点，或出现多个时间。');continue
    }
    const at=Date.parse(due+':00+08:00')
    if(!Number.isFinite(at)||at<=Date.parse(stamp)||at>Date.parse(stamp)+31*86400000){
      ask('时间已过或超过 31 天，请人工安排核查。');continue
    }
    if(!correction&&(!action.test(line)||!/^我(?:会|负责|来|承诺|将|答应|在|于|今|明|后天|(?:下|本|这)?(?:周|星期))/.test(line)||
      /请|由|转给|让|代替/.test(line)||one?.kind!=='commitment'||one.owner!==speaker)){
      ask('只为本人明确承诺的核查事项自动设提醒。');continue
    }
    out.push({...basic,kind,due:new Date(at).toISOString(),reason:kind==='adjust'?'原发言人提出明确改期。':'原发言人承诺按时核查。'})
  }
  return out
}
