import test from 'node:test'
import assert from 'node:assert/strict'
import {recordPreview} from '../src/record-preview.ts'

test('资料预览 · 正确识别引号内的换行和逗号、表头空格和 UTF-8 字节序标记',()=>{
  assert.deepEqual(recordPreview('\uFEFF产线,时长,备注\r\n甲,08,"手动,\n复核"\r\n乙,11,完成'),{
    label:'CSV',headers:['产线','时长','备注'],count:2,rows:[['甲','08','手动,\n复核'],['乙','11','完成']]
  })
  assert.deepEqual(recordPreview('部门\t编号\n乙\t001'),{
    label:'TSV',headers:['部门','编号'],count:1,rows:[['乙','001']]
  })
})
test('资料预览 · 只读前六行，JSON 不执行公式，畸形、嵌套与超限输入不展示推断结果',()=>{
  const json=Array.from({length:7},(_,n)=>({部门:'=SUM(1,2)',编号:n,正常:true,备注:null}))
  const result=recordPreview(JSON.stringify(json))!
  assert.equal(result.count,7)
  assert.equal(result.label,'JSON')
  assert.equal(result.rows.length,6)
  assert.deepEqual(result.rows[0],['"=SUM(1,2)"','0','true','null'])
  for(const input of ['','文字\n文字','空,表头','重复,重复\n1,2','a,b\n"引号,1','a,b\n1,2,3','[null]','[]',
    '[{"a":{"b":1}}]','[{"a":1},{"b":2}]','[[]]','[','[{}]','[]'.repeat(51000)])
    assert.equal(recordPreview(input),undefined)
})
