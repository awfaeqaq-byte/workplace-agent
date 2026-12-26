import assert from 'node:assert/strict'
import test from 'node:test'
import type {Pool} from 'pg'
import {createApi} from '../server/api.ts'

test('无效前端目录在申请连接、启动监听或后台任务前即被拒绝',async()=>{
  const original=process.env.NEXUS_UI_DIR
  let connected=0
  const pool={connect(){connected++;throw Error('不应打开数据库连接')}} as unknown as Pool
  try{
    for(const ui of ['.local/checks/ui','../dist','/tmp/private-dist']){
      process.env.NEXUS_UI_DIR=ui
      await assert.rejects(createApi(pool,0),/前端目录/)
      assert.equal(connected,0)
    }
  }finally{
    if(original===undefined)delete process.env.NEXUS_UI_DIR
    else process.env.NEXUS_UI_DIR=original
  }
})
