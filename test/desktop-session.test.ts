import test from 'node:test'
import assert from 'node:assert/strict'
import {AgentSession} from '../server/desktop/agent-session.ts'

const plan={first:{action:'read' as const,target:''},goal:'都有啥',context:{live:true},view:'v1'}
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
test('回执仅供本次对话复用，不保存原始页面，不跨身份、重置或访问期限',()=>{
  const turns=new AgentSession()
  for(let n=0;n<5;n++)turns.remember(1,'t','问题'+n,'确认打开了课程')
  assert.equal(turns.recent(1,'t').length,3)
  assert.equal(turns.recent(1,'t').at(-1)?.goal,'问题4')
  assert.deepEqual(turns.recent(2,'t'),[])
  assert.deepEqual(turns.recent(1,'changed'),[])
  turns.remember(1,'t','内部','口令:secret')
  assert.doesNotMatch(JSON.stringify(turns.recent(1,'t')),/secret/)
  turns.close()
  assert.deepEqual(turns.recent(1,'t'),[])
})
