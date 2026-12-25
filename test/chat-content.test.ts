import test from 'node:test'
import assert from 'node:assert/strict'
import {sensitive,safeEnd} from '../server/chat/content.ts'

test('对话流 · 先检查完整字段，避免把敏感串分块发出',()=>{
  const body='公开部分。'
  const auth='sk-'+'a'.repeat(21)
  for(let i=1;i<auth.length-1;i++)assert.equal(safeEnd(body+auth.slice(0,i),false),body.length)
  assert.throws(()=>safeEnd(body+auth,true))
  assert.equal(safeEnd(body+'👋'[0],false),body.length)
  assert.equal(safeEnd(body+'👋',true),body.length+2)
  assert.equal(sensitive('这笔毛利只有 800 元吗？'),false)
  assert.equal(sensitive('账号口令：一个演示占位符'),true)
  assert.throws(()=>safeEnd('令牌=example',false))
})
