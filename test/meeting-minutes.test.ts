import assert from 'node:assert/strict'
import test from 'node:test'
import {localMinutes,minutesMarkdown,formatTranscript,meetingIntent} from '../shared/meeting-minutes.ts'
import {validateBrief} from '../server/meetings/brief.ts'
import {sensitive} from '../server/chat/content.ts'
import {draftIssue} from '../src/chat-draft.ts'
import {chatMeeting} from '../src/meeting-intent.ts'
const day='2026-12-27'
const body=['[00:01] 林岚：今天决定先在三号线试用，不调整报价。','许宁：我明天下午三点前核对库存。','许宁：更正，库存改到后天下午四点。','陈远：如果审批通过，我会提交报告。','周怡：能否周五发货？','陈远：建议下单，还没决定。'].join('\n')

test('纪要以发言为证，修改同一承诺的时间，条件、提议、问题不作决议',()=>{
  const b=localMinutes(body,day)
  assert.equal(b.method,'local')
  const decisions=b.items.filter(x=>x.kind==='decision')
  assert.equal(decisions.length,1)
  assert.deepEqual(decisions[0].refs,[1])
  const task=b.items.find(x=>x.kind==='action')
  assert.deepEqual(task?.refs,[2,3])
  assert.equal(task?.owner,'许宁')
  assert.equal(task?.deadline,'后天下午四点')
  assert.equal(b.items.filter(x=>x.kind==='action').length,1)
  assert.ok(b.items.find(x=>x.kind==='open'&&x.refs.includes(4)))
  assert.ok(b.items.find(x=>x.kind==='open'&&x.refs.includes(5)))
  const output=minutesMarkdown(b,body,day,'先核原文')
  assert.match(output,/先核原文/)
  assert.match(output,/00:01/)
  assert.match(output,/后天下午四点/)
})
test('已撤回的承诺、无明确承诺的转述，不会当作行动项',()=>{
  const b=localMinutes('王芳：我明天上午十点核对合同。\n王芳：取消核对合同。\n周怡：据说决定明天签约。\n李然：尚未确定能否交付。',day)
  assert.equal(b.items.some(x=>x.kind==='action'||x.kind==='decision'),false)
  assert.deepEqual(b.items.find(x=>x.kind==='change')?.refs,[1,2])
})
test('长记录跨三万字仍覆盖末尾并保留原始行号',()=>{
  const b=localMinutes('会上继续讨论。目前仍无新消息。\n'.repeat(2222)+'林岚：会议决定周一试运行。',day)
  assert.deepEqual(b.items.find(i=>i.kind==='decision')?.refs,[2223])
})
test('会议来源和时间有据可查，混合音轨不能冒充具名承诺',()=>{
  const text=formatTranscript([{source:'tab',at:8500,text:'我负责核对订单'}, {source:'room',speaker:'周怡',at:20800,text:'确定由采购复核'}, {source:'caption',at:30000,text:'李然：我来准备报告。'}])
  assert.match(text,/\[00:08\] 我负责核对订单/)
  assert.match(text,/\[00:20\] 周怡：确定由采购复核/)
  assert.match(text,/李然：我来准备报告。/)
  assert.equal(localMinutes(text,day).items.some(x=>x.kind==='action'&&x.refs.includes(1)),false)
})
test('模型输出引用必须真实存在，负责人和期限不能凭空添加',()=>{
  const item={kind:'action',text:'复核库存',refs:[2],owner:'许宁',deadline:'明天下午三点'}
  const raw=(patch:object)=>JSON.stringify({title:'产线试用',items:[{...item,...patch}]})
  assert.equal(validateBrief(raw({}),body).method,'codex')
  for(const bad of [{refs:[77]},{refs:[]},{owner:'张三'},{deadline:'后天下午五点'},{text:'库存少了 400 台'}])
    assert.throws(()=>validateBrief(raw(bad),body))
})
test('用户可从聊天进入听会或生成纪要，不转发带口令的会议链接',()=>{
  assert.equal(meetingIntent('来参加会议，帮我整理会议纪要')?.mode,'listen')
  assert.equal(meetingIntent('帮我整理会议纪要')?.mode,'minutes')
  assert.equal(meetingIntent('帮我加入腾讯会议 https://meeting.tencent.com/dm/abc?pwd=123')?.url,'https://meeting.tencent.com/dm/abc?pwd=123')
  assert.equal(meetingIntent('帮我参加会议 https://meeting.tencent.com.fake.test/abc')?.url,undefined)
  assert.equal(meetingIntent('会议纪要应该包含哪些内容？'),null)
  assert.equal(meetingIntent('帮我搜一下会议助手开源项目'),null)
  assert.equal(meetingIntent('打开B站'),null)
})
test('入会链接、口令和会议号不会经通用问答、职责或浏览器任务外传',()=>{
  for(const secret of ['会议链接是 https://custom.example.org/room/abc?pwd=DEMO','入会口令 DEMOPASS',
    '看下 http://meet.google.com/aaa-bbbb-ccc','会议地址是 meet.google.com/aaa-bbbb-ccc',
    '打开 https://example.org/?next=https%3A%2F%2Fmeet.google.com%2Faaa-bbbb-ccc',
    '不要参加会议，口令 DEMO','开会，会议号 123-456-789','https://x.test/?passcode=Fake','帮我整理会议纪要：会议口令 DEMO，明天跟进']){
    assert.ok(sensitive(secret),secret)
    for(const key of ['chat','studio','watch'] as const)assert.ok(draftIssue(key,secret),secret)
    assert.equal(chatMeeting(secret,'general',false),null)
  }
  const invitation='已有 https://example.org，请参加 https://meeting.tencent.com/dm/abc?pwd=test'
  assert.equal(chatMeeting(invitation,'general',false)?.platform,'腾讯会议')
  assert.ok(!draftIssue('chat',invitation))
  assert.ok(draftIssue('watch',invitation))
  assert.ok(sensitive(invitation))
  assert.ok(!sensitive('阅读文档 https://docs.feishu.cn/docx/sample'))
  assert.equal(meetingIntent('在 B 站搜会议总结'),null)
  assert.equal(meetingIntent('周会总结一下并跟进')?.mode,'minutes')
  assert.equal(chatMeeting('帮我记录会议纪要：小陈负责检查','auto',false)?.raw,'小陈负责检查')
})

test('同一行的承诺与风险各自关联原始分句，更正按真实先后处理',()=>{
  const record=['李工：我明天下午三点核对合同。采购风险尚未排除。','李工：合同核对改到后天上午十点。',
    '李工：合同核对改到后天下午五点。','李工：合同核对改到后天上午十点。'].join('\n')
  const items=localMinutes(record,day).items
  const follow=items.find(x=>x.kind==='action')
  assert.equal(follow?.deadline,'后天上午十点')
  assert.deepEqual(follow?.fragmentIds,['1-0','2-0','3-0','4-0'])
  assert.deepEqual(items.find(i=>i.text.includes('采购风险'))?.fragmentIds,['1-1'])
})
test('撤回核对安排及明确撤回上一决定都保留前后依据，不继续列作承诺或已决定',()=>{
  for(const record of ['李工：我明天下午三点核对合同。\n李工：撤回核对合同的安排。',
    '林岚：我们决定采用甲方案。\n林岚：撤回刚才的决定。']){
    const items=localMinutes(record,day).items
    assert.equal(items.some(x=>x.kind==='decision'||x.kind==='action'),false)
    assert.deepEqual(items.find(x=>x.kind==='change')?.refs,[1,2])
  }
})
test('模型不能只按前半段承诺、指派或旧时点生成行动项',()=>{
  const first='李工：我明天下午三点核对合同。'
  const brief=(text:string,refs=[1],deadline='明天下午三点',owner='李工')=>
    validateBrief(JSON.stringify({title:'跟进',items:[{kind:'action',text:'核对合同',owner,deadline,refs}]}),text,day).items[0]
  assert.equal(brief(first).kind,'action')
  const amended=first+'\n李工：合同核对改到后天下午五点。'
  assert.equal(brief(amended,[1,2],'后天下午五点').kind,'action')
  for(const old of [brief(first+'\n李工：取消合同核对。'),brief(amended),brief(amended,[1,2]),
    brief('李工：明天下午三点请王工核对合同。'),brief('李工：请王工明天下午三点核对合同。',[1],'明天下午三点','王工'),
    brief('李工：我会请王工明天下午三点核对合同。'),brief('李工：我们明天下午三点负责核对合同。')]){
    assert.notEqual(old.kind,'action')
    assert.equal(old.deadline,undefined)
    assert.equal(old.owner,undefined)
  }
  const stale=validateBrief(JSON.stringify({title:'决定',items:[{kind:'decision',text:'采用甲方案',refs:[1]}]}),
    '林岚：我们决定采用甲方案。\n林岚：撤回刚才的决定。',day)
  assert.notEqual(stale.items[0].kind,'decision')
})
test('“我明天负责”不把日期当人名，转述请同事完成不自动归到发言人',()=>{
  const entries=localMinutes('李工：我明天负责核对合同。\n王芳：我会请林岚核对库存。',day).items
  assert.equal(entries[0].owner,'李工')
  assert.equal(entries[0].kind,'action')
  assert.equal(entries[1].kind,'open')
})

const longBreak='主持人：继续核对各地区的进展。\n'.repeat(2200)
test('长纪要 · 开头承诺、跨段改期与撤回按完整原文定位，末尾新决定仍可见',()=>{
  const start='李工：我明天下午三点核对合同。\n'
  const middle='李工：合同核对改到后天下午五点。\n'
  const updated=localMinutes(start+longBreak+middle,day)
  const action=updated.items.find(x=>x.kind==='action')
  assert.equal(action?.deadline,'后天下午五点')
  assert.deepEqual(action?.refs,[1,2202])
  const ended=localMinutes(start+longBreak+middle+longBreak+'李工：撤回核对合同的安排。\n高工：决定采用乙方案。',day)
  assert.ok(!ended.items.some(x=>x.kind==='action'))
  const change=ended.items.find(x=>x.kind==='change')
  assert.deepEqual(change?.refs,[1,2202,4403])
  assert.deepEqual(change?.fragmentIds,['1-0','2202-0','4403-0'])
  assert.deepEqual(ended.items.find(x=>x.kind==='decision')?.refs,[4404])
})
test('长纪要 · 他人改期、本人询问、同人异单都不覆盖原承诺',()=>{
  const start='李工：我明天下午三点核对甲方合同。\n'
  const later='王工：甲方合同改到后天下午五点。\n李工：能否取消甲方合同核对？\n李工：乙方合同改到后天下午五点。'
  const brief=localMinutes(start+longBreak+later,day)
  assert.deepEqual(brief.items.filter(x=>x.kind==='action').map(x=>[x.owner,x.deadline,x.refs]),[['李工','明天下午三点',[1]]])
  assert.ok(brief.items.some(x=>x.kind==='open'&&x.refs.includes(2204)))
})
test('长纪要 · 多个同类承诺未指明是哪一份，只标待核，不把两单拼成一单',()=>{
  const start='李工：我明天下午三点核对甲方合同。\n李工：我明天下午四点核对乙方合同。\n'
  const ambiguous=localMinutes(start+longBreak+'李工：取消合同核对。',day)
  assert.ok(!ambiguous.items.some(x=>x.kind==='action'||x.kind==='change'))
  assert.deepEqual(ambiguous.items.filter(x=>x.kind==='open').map(x=>x.refs),[[1],[2],[2203]])
  const clear=localMinutes(start+longBreak+'李工：撤回甲方合同核对。',day)
  assert.deepEqual(clear.items.find(x=>x.kind==='action')?.refs,[2])
  assert.deepEqual(clear.items.find(x=>x.kind==='change')?.refs,[1,2203])
})
test('长纪要 · 五十万字整场保留首尾重点，输出和运行时间有界',t=>{
  const intro='李工：我明天下午三点核对合同。\n'
  const ending='李工：取消合同核对。\n林岚：会议决定先在三号线试用。\n王芳：我明天上午九点核对设备。'
  const body=Array.from({length:30},(_,i)=>'刘工：决定复核第'+i+'批样品。\n高工：我来核对第'+i+'份订单。\n').join('')
  const budget=500000-intro.length-body.length-ending.length-1
  const fill='小陈：我们继续讨论原材料的成本和交期。\n'
  const raw=intro+body+fill.repeat(Math.ceil(budget/fill.length)).slice(0,budget)+'\n'+ending
  assert.equal(raw.length,500000)
  const before=performance.now()
  const brief=localMinutes(raw,day)
  const elapsed=performance.now()-before
  t.diagnostic('500,000 字耗时 '+Math.round(elapsed)+' ms')
  assert.ok(elapsed<5000)
  assert.equal(brief.limited,true)
  assert.ok(brief.items.length<=101)
  assert.ok(!brief.items.some(x=>x.kind==='action'&&x.owner==='李工'))
  assert.ok(brief.items.some(x=>x.kind==='change'&&x.refs[0]===1))
  assert.ok(brief.items.some(x=>x.kind==='decision'&&x.text.includes('三号线')))
  assert.ok(brief.items.some(x=>x.kind==='action'&&x.owner==='王芳'&&x.refs[0]===raw.split('\n').length))
})
test('长纪要 · 48 份并行合同反复改期仍按编号匹配，证据保留起点和最新更正',t=>{
  const start=Array.from({length:48},(_,i)=>'许宁：我负责核对第'+i+'份合同。\n').join('')
  const edits=Array.from({length:48},(_,i)=>'许宁：第'+i+'份合同核对改到明天下午五点。\n').join('')
  const rounds=Math.floor((500000-start.length)/edits.length)
  const before=performance.now()
  const b=localMinutes(start+edits.repeat(rounds),day)
  const elapsed=performance.now()-before
  t.diagnostic('密集改期 '+rounds*48+' 次耗时 '+Math.round(elapsed)+' ms')
  assert.ok(elapsed<5000)
  assert.equal(b.limited,true)
  assert.ok(b.items.length>0&&b.items.length<=24)
  for(const item of b.items){
    assert.equal(item.kind,'action')
    assert.equal(item.deadline,'明天下午五点')
    assert.ok(item.refs.length<=8)
    assert.equal(item.refs.at(-1),item.refs[0]+48*rounds)
    assert.ok(item.refs.every(n=>(n-item.refs[0])%48===0))
  }
  const short=localMinutes(start+edits.repeat(10),day)
  assert.equal(short.items[0].refs.length,11,'可编辑短记录保留全部更正依据')
})
test('长纪要 · 同人过多未决事项时先核对，不能依靠无对象的更正猜测',()=>{
  const promises=Array.from({length:55},(_,i)=>'李工：我明天下午三点核对第'+i+'份合同。\n').join('')
  const b=localMinutes(promises+longBreak+'李工：更正，明天下午四点。',day)
  assert.ok(b.limited)
  assert.ok(!b.items.some(x=>x.kind==='action'))
  assert.ok(b.items.some(x=>x.kind==='open'&&x.text.includes('更正')))
})
test('长纪要 · 被显示上限略过的原决定，末尾撤回时仍能追溯',()=>{
  const start=Array.from({length:32},(_,i)=>'代表'+i+'号：会议决定试用第'+i+'号方案。\n').join('')
  const b=localMinutes(start+longBreak+'代表15号：撤回刚才的决定。',day)
  assert.ok(b.limited)
  assert.deepEqual(b.items.find(x=>x.kind==='change')?.refs,[16,2233])
})
