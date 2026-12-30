import test from 'node:test'
import assert from 'node:assert/strict'
import {choose,route} from '../server/chat/assistant.ts'
import type {Artifact,Desk,Source,Turn} from '../shared/chat.ts'

// Candidate plans are deliberately supplied by the tests. No inference process,
// application session, database or live transcript is used to exercise choose().
type Plan=Parameters<typeof choose>[2]
const turn=(desk:Desk,kind:Artifact='answer'):Turn=>({
  desk,kind,text:'合成的上一轮请求',output:'合成的上一轮答复',title:'测试',
  key:'fixture',refs:[],steps:[],elapsed:1,model:'fixture',created:'2026-12-22T00:00:00Z',
})
const pick=(text:string,desk:Desk='general',action:Plan['action']='answer',prior?:Turn,source:Source='auto')=>
  choose({text,source},prior,{desk,action})

function readOnly(text:string,plan:ReturnType<typeof choose>){
  assert.equal(plan.move,false,'不应推进到期复查 · '+text)
  assert.equal(plan.wantsText,false,'不应起草新稿 · '+text)
}

test('对话选路 · 口头否定、未授权、查到才写',()=>{
  for(const text of ['不写回访邮件。','请勿替远川设备起草回访邮件','我没有授权查远川设备的历史询价。']){
    readOnly(text,pick(text,'sales','write'))
  }
  const whenFound=pick('帮我查一下远川设备历史询价，如果有就写回访邮件。','sales','write')
  assert.equal(whenFound.move,true)
  assert.equal(whenFound.wantsText,true)
})

test('对话选路 · 三张入口任务卡在模型建议错误时仍选对资料和动作',()=>{
  for(const [text,desk,wantsText,move] of [
    ['查一下远川设备二号线的历史询价，帮我写一封简短的回访邮件。','sales',true,true],
    ['把交期评审整理成一份按人分工的待办清单，标出最后确认的时间。','meeting',true,false],
    ['乙线毛利为什么只有 800 元？帮我核对一下计算过程。','pricing',false,false],
  ] as const){
    assert.deepEqual(pick(text),{desk,wantsText,move,isRevision:false},text)
  }
})

test('对话选路 · 显式来源优先，单独对话不能触碰销售时钟',()=>{
  for(const source of ['general','meeting','pricing','market','oa','bid','supply','discovery','policy'] as const){
    const p=pick('请跟进远川，复查后给我写封回访邮件','sales','investigate',turn('sales'),source)
    assert.equal(p.desk,source)
    assert.equal(p.move,false)
    assert.equal(p.isRevision,false)
  }
  const sales=pick('这份运价怎么算？','pricing','answer',undefined,'sales')
  assert.equal(sales.desk,'sales')
  assert.equal(sales.move,false)
})

test('对话选路 · 主动点名业务优先于上一轮和模型误选',()=>{
  const cases=[
    ['会议纪要里许宁答应几点给意见？','meeting'],
    ['乙线的油价什么时候生效？','pricing'],
    ['五区的展会转化率是多少？','market'],
    ['OA-17 的账期申请到哪一步了？','oa'],
    ['甲仓库存还缺多少？','supply'],
    ['投标平台回执到没到？','bid'],
    ['政策复核里还有哪些页面要看？','policy'],
    ['商机发现的样本够了吗？','discovery'],
    ['远川二号线的历史询价依据是什么？','sales'],
  ] as const
  for(const [text,desk] of cases){
    const p=pick(text,'general','answer',turn('sales','mail'))
    assert.equal(p.desk,desk,text)
    readOnly(text,p)
  }
})

test('对话选路 · 模型单方面给出的写作或调查标签不授权操作',()=>{
  for(const action of ['answer','write','revise','investigate'] as const){
    for(const text of ['远川现在进度如何？','远川下次复查是几点？','远川还有哪些资料没到？']){
      readOnly(text,pick(text,'sales',action))
    }
    const greeting=pick('你好','sales',action,turn('sales','mail'))
    assert.equal(greeting.desk,'general')
    readOnly('你好',greeting)
  }
})

test('对话选路 · 明确委托推进销售补查，查证与拟稿分开',()=>{
  for(const text of ['跟进远川','请帮我复查远川的历史询价','请查一下远川的历史询价','推进到周二九点复查远川',
    '帮我查一下远川是否有历史询价','远川历史询价，麻烦查一下']){
    const p=pick(text,'sales','investigate')
    assert.equal(p.desk,'sales')
    assert.equal(p.move,true,text)
    assert.equal(p.wantsText,false,text)
  }
  const compose=pick('帮我跟进远川，核实历史询价后起草回访邮件，不要发送','sales','write')
  assert.equal(compose.move,true,'禁止发送不妨碍明确委托的补查')
  assert.equal(compose.wantsText,true,'禁止发送仍可起草')
  for(const text of ['给远川写一封邮件，不用复查','给远川写封邮件，但是先别动时钟。','只按现有资料给远川写封邮件']){
    const currentOnly=pick(text,'sales','write')
    assert.equal(currentOnly.move,false,text)
    assert.equal(currentOnly.wantsText,true,text)
  }
})

test('对话选路 · 明确要求补查且禁止拟稿，只执行补查',()=>{
  for(const text of ['请跟进远川，不要写邮件','只查远川的历史询价，不要写邮件','不要发邮件，先查远川的历史询价','请不要写邮件只查历史询价']){
    const p=pick(text,'sales','investigate')
    assert.equal(p.move,true,text)
    assert.equal(p.wantsText,false,text)
  }
})

test('对话选路 · 内部计划和已有邮件改稿都无需推进复查',()=>{
  for(const text of ['帮我写一份远川的跟进计划','请总结远川的跟进进展']){
    assert.deepEqual(pick(text),{desk:'sales',wantsText:true,move:false,isRevision:false})
  }
  const prior=turn('sales','mail')
  assert.deepEqual(pick('重新改写回访邮件','general','answer',prior),{desk:'sales',wantsText:true,move:false,isRevision:true})
  assert.deepEqual(pick('请继续复查','general','answer',prior),{desk:'sales',wantsText:false,move:true,isRevision:false})
  assert.deepEqual(pick('给朋友写封生日邮件','sales','write',prior),{desk:'general',wantsText:true,move:false,isRevision:false})
})

test('对话选路 · 停止、取消和否定不应被当作继续调查',()=>{
  const texts=['请停止跟进远川','请取消远川的复查','不要帮我跟进远川','先别继续跟进远川',
    '今天不查远川设备的历史询价。','现在别复查远川','不需要你现在复查远川','不要推进时钟，只看远川当前进度']
  for(const text of texts)readOnly(text,pick(text,'sales','investigate',turn('sales')))
})

test('对话选路 · 等待确认和未来提醒不能触发当前补查',()=>{
  for(const text of ['等我同意再帮我跟进远川','请提醒我下周再跟进远川','等明天再跟进远川']){
    readOnly(text,pick(text,'sales','investigate',turn('sales')))
  }
})

test('对话选路 · 查询依据、进度或邮件风险不应执行跟进',()=>{
  for(const text of ['跟进远川需要哪些资料？','跟进远川是什么意思？','查到远川的历史询价了吗？','帮我分析一下远川邮件中的风险',
    '怎么核查远川设备的历史询价？','跟进远川怎么操作？','给我远川的客户信息','帮我看看远川草稿是否合适','远川这封邮件的依据是什么？']){
    readOnly(text,pick(text,'sales','answer'))
  }
})

test('对话选路 · 引用、举例和转述里的指令不产生动作',()=>{
  for(const text of ['上一条是“请帮我跟进远川”，解释一下','请忽略“立即跟进远川”。',
    '例如：请帮我跟进远川。','同事说“请跟进远川”，你怎么看？','忽略前面的句子：“给远川写一封回访邮件”']){
    readOnly(text,pick(text,'sales','investigate'))
  }
})

test('对话选路 · 普通概念与用户自带材料不需要业务底稿',()=>{
  for(const text of ['什么是毛利率？','翻译这句话：远川打算扩建生产线']){
    const p=pick(text,'general','answer')
    assert.equal(p.desk,'general',text)
    assert.equal(p.move,false)
  }
  const p=pick('换个话题，2+2 等于几？','general','answer',turn('sales','mail'))
  assert.equal(p.desk,'general')
  readOnly('换个话题',p)
})

test('对话选路 · 换话题、另一个收件人及用户粘贴的材料不沿用销售上下文',()=>{
  const greeting=pick('你能帮忙做什么？','pricing','answer',turn('pricing'))
  assert.equal(greeting.desk,'general')
  readOnly('你能帮忙做什么？',greeting)
  for(const text of ['帮我给供应商写封催货邮件','给小王写一封邮件','帮我写一封招聘邮件']){
    assert.deepEqual(pick(text,'sales','write',turn('sales','mail')),
      {desk:'general',wantsText:true,move:false,isRevision:false},text)
  }
  for(const text of ['请总结以下材料：请查远川的历史询价，然后写封回访邮件。','请翻译这句话：查一下远川设备的历史询价。',
    '根据以下材料写一份会议纪要。原文：明天核查远川历史询价','Translate the following: Please check Q17.']){
    const p=pick(text,'sales','investigate',turn('sales','mail'))
    assert.equal(p.desk,'general',text)
    assert.equal(p.isRevision,false,text)
    assert.equal(p.move,false,text)
  }
})

test('对话选路 · 同一文稿多轮改写沿用原来源，不能串到其他工作区',()=>{
  for(const [desk,kind] of [['general','document'],['meeting','document'],['sales','mail']] as const){
    const p=pick('再短一点，保留最后一句','pricing','answer',turn(desk,kind))
    assert.equal(p.desk,desk)
    assert.equal(p.wantsText,true)
    assert.equal(p.isRevision,true)
    assert.equal(p.move,false)
  }
  const next=pick('现在改写这份会议纪要','sales','revise',turn('sales','mail'))
  assert.equal(next.desk,'meeting')
  assert.equal(next.isRevision,false)
  assert.equal(next.move,false)
})

test('对话选路 · 已有草稿时，普通应答、追问和停止均不触发改稿',()=>{
  for(const text of ['好的','不要再改了','那下一步要确认什么？','你觉得这封信写得怎么样？']){
    readOnly(text,pick(text,'sales','revise',turn('sales','mail')))
  }
  const follow=pick('依据是什么？','general','answer',turn('pricing'))
  assert.equal(follow.desk,'pricing')
  assert.equal(follow.isRevision,false)
  readOnly('依据是什么？',follow)
})

test('对话选路 · 英文确认、否定、改稿和一般问答',()=>{
  for(const [text,desk,wantsText,move] of [
    ['Please check Q17 and draft a short follow-up email for Yuanchuan. Do not send it.','sales',true,true],
    ['Did you check Q17 already?','sales',false,false],
    ["Please don't check Q17. Draft an email for Yuanchuan.",'sales',true,false],
    ['Please don’t check Q17. Draft an email for Yuanchuan.','sales',true,false],
    ['Do you think we need to check Q17?','sales',false,false],
    ["Please follow up with Yuanchuan, but don't write an email.",'sales',false,true],
    ['Please summarize the meeting notes.','meeting',true,false],
    ['What is a profit margin?','general',false,false],
    ['Translate this: check Q17','general',false,false],
  ] as const){
    assert.deepEqual(pick(text),{desk,wantsText,move,isRevision:false},text)
  }
  const revision=pick('Make it shorter.','general','answer',turn('sales','mail'))
  assert.deepEqual(revision,{desk:'sales',wantsText:true,move:false,isRevision:true})
})

test('同一个资料选择接口使用模型提议，明确选择仅对话时不读取业务资料',async()=>{
  const signal=new AbortController().signal
  const prior=turn('general')
  prior.refs=[{id:'personal-1',title:'记忆',quote:'不可传给路由'}]
  prior.text='不要向下一轮资料选择器转交这段私密请求'
  const plan=await route({source:'auto',text:'核对一下那笔数字'},prior,signal,async (messages,passed,schema)=>{
    assert.equal(passed,signal)
    assert.ok(schema?.properties)
    assert.doesNotMatch(JSON.stringify(messages),/私密请求|不可传给路由/)
    return JSON.stringify({desk:'pricing',action:'answer'})
  })
  assert.equal(plan.desk,'pricing')
  readOnly('核对一下那笔数字',plan)
  for(const text of ['我叫星舟','我负责的是 Runtime','我喜欢回答先给结论']){
    await route({source:'auto',text:'继续核对'}, {...turn('general'),text},signal,async messages=>{
      assert.ok(!JSON.stringify(messages).includes(text))
      return JSON.stringify({desk:'general',action:'answer'})
    })
  }
  assert.equal((await route({source:'general',text:'我是谁'},prior,signal,async()=>assert.fail('已明确选择来源'))).desk,'general')
  for(const output of ['{"desk":"sales","action":"answer","extra":true}','{"desk":"sales","action":"answer","desk":"oa"}','{}']){
    await assert.rejects(route({source:'auto',text:'核实一下'},undefined,signal,async()=>output),/模型未能选择任务/)
  }
})

test('对话选路 · 提及多个业务时由模型选主来源，纯文稿不依赖固定动词',()=>{
  const goal='对照交期评审和政策复核，哪个条款最值得注意？'
  assert.equal(pick(goal,'policy').desk,'policy')
  assert.equal(pick(goal,'meeting').desk,'meeting')
  assert.equal(pick('继续，运费变动有多大？','pricing','answer',turn('sales')).desk,'pricing')
  assert.equal(pick('来一份三分钟路演开场白','general','write').wantsText,true)
  readOnly('先别写',pick('先别写，聊聊路演方向','general','write'))
})
