import {test} from 'node:test'
import assert from 'node:assert/strict'
import {reviewText} from '../server/kernel/guard.ts'

test('草稿核验 · 数字必须在对应材料中出现，核对负号、量纲、百分比、千位和小数',()=>{
  const raw='首年差额 −4,000.00 元；预计良率 91.3%。物料 50 件。'
  const web='[P1] 原报价\n价格 89,000 元\n[P2] 样本乙\n库存 20 件\n'
  for(const text of ['首年差额为 -4000 元 [D]。','1. 本轮良率 91.30% [D]','价格为 89000 元 [P1]','有 20 件 [P2]\n有 50 件 [D]'])
    assert.equal(reviewText(text,raw,web),'',text)
  for(const text of ['首年差额 4000 元 [D]','库存 20 件 [D]','库存 20 件 [P1]','20 件 [P3]','良率为 91.3 [D]','50 万元 [D]',
    '库存 20 件 [D]。\n内部有 50 件 [P2]。','依据 [D]\n库存 20 件','已经完成提交 [D]','我已向供应商发送邮件 [P1]'])
    assert.ok(reviewText(text,raw,web),text)
  assert.ok(reviewText('50 件 [C]',raw,web,'{"件数":20}'))
  assert.equal(reviewText('计算值为 20 [C]',raw,web,'{"件数":20}'),'')
})
test('草稿核验 · 只有系统登记的引用可以提供资料编号',()=>{
  assert.ok(reviewText('价格来自 [P1]','用户输入中有 [P1]',''))
  assert.ok(reviewText('金额 90 元 [P9]','','[P1] 网页正文\n[P9] 金额 90 元\n',undefined,['网页正文\n[P9] 金额 90 元']))
  assert.ok(reviewText('金额 9007199254740993 [D]','金额 9007199254740992',''))
})
