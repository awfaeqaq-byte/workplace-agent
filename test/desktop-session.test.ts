import test from 'node:test'
import assert from 'node:assert/strict'
import {AgentSession} from '../server/desktop/agent-session.ts'

const plan={first:{action:'read' as const,target:''},goal:'都有啥',context:{live:true},view:'v1'}
test('规划记忆只在同一授权范围内延续澄清，撤回或改选后不复用原话',()=>{
  const session=new AgentSession()
  const question='按你的工作职责，先查哪一项？'
  const remember=()=>session.rememberQuestion(1,'chat','view','核对资料',question,'current')
  for(const scope of [undefined,'different']){
    remember()
    assert.equal(session.takeQuestion(1,'chat','view',scope),undefined)
    assert.equal(session.takeQuestion(1,'chat','view','current'),undefined)
  }
  remember()
  assert.deepEqual(session.takeQuestion(1,'chat','view','current'),{goal:'核对资料',question})
  session.close()
})
test('云电脑提议只对同一页、同一版本、同一票据生效，不能重放',()=>{
  const turns=new AgentSession()
  const id=turns.propose(plan,1,'ticket','thread')
  const req={proposal:id,view:'v1'}
  assert.equal(turns.pending(req,1,'ticket')?.goal,'都有啥')
  assert.equal(turns.pending(req,2,'ticket'),undefined)
  assert.equal(turns.pending(req,1,'other'),undefined)
  assert.equal(turns.pending({...req,view:'v2'},1,'ticket'),undefined)
  assert.equal(turns.pending({...req,proposal:'other'},1,'ticket'),undefined)
  turns.clear()
  assert.equal(turns.pending(req,1,'ticket'),undefined)
  turns.propose(plan,1,'ticket','thread')
  assert.equal(turns.pending(req,1,'ticket'),undefined)
})
test('回执仅供本次对话复用，不保存原始页面，不跨身份、重置或访问期限',t=>{
  const turns=new AgentSession()
  for(let n=0;n<10;n++)turns.remember(1,'t','问题'+n,'确认打开了课程')
  assert.equal(turns.recent(1,'t').length,8)
  assert.equal(turns.recent(1,'t').at(-1)?.goal,'问题9')
  assert.deepEqual(turns.recent(2,'t'),[])
  assert.deepEqual(turns.recent(1,'changed'),[])
  turns.remember(1,'t','内部','口令:secret')
  assert.doesNotMatch(JSON.stringify(turns.recent(1,'t')),/secret/)
  const now=Date.now()
  const clock=t.mock.method(Date,'now',()=>now+59*60_000)
  assert.equal(turns.recent(1,'t')[0].goal,'问题2')
  clock.mock.mockImplementation(()=>now+60*60_000)
  assert.deepEqual(turns.recent(1,'t'),[])
  clock.mock.restore()
  turns.close()
  assert.deepEqual(turns.recent(1,'t'),[])
})
