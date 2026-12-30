import {test} from 'node:test'
import assert from 'node:assert/strict'
import {reviewSource} from '../server/live/research-review.ts'
import type {LiveRun} from '../shared/live.ts'
import type {ResearchGrant} from '../shared/research.ts'

const grant:ResearchGrant={topic:'equipment',subject:'',confirmed:true,domains:[],provider:'bing',budget:4}
const target={group:'AX-310',groupBy:'型号',model:'AX-310'}
function check(text:string,title='设备报价'){
  const at='2026-01-05T00:00:00Z'
  const report:LiveRun={at,summary:'',findings:[],next:[],changes:[],metrics:[],warnings:[],trace:[],reused:false,
    evidence:[{at,title:'本机',url:'',excerpt:'型号,旧机残值(元)\nAX-310,10000',digest:'input'},
      {at,title,url:'https://vendor.org/price',excerpt:text,digest:'source'}]}
  return reviewSource(grant,report,2,target)
}
test('公开报价已含以旧换新抵扣时不采作新机原价，保留明确未抵扣价',()=>{
  const offer='型号 AX-310 新机报价 89000 元/台，有效至 2026-01-31'
  assert.equal(check(offer+'，未抵扣残值').quote?.value,89000)
  for(const terms of ['以旧换新后','已扣除残值','残值已折抵']){
    const source=check(offer+'，'+terms)
    assert.equal(source.quote,undefined,terms)
    assert.match(source.reason,/残值|抵扣/)
  }
  const csv='型号,新机报价(元),有效至,备注\nAX-310,89000,2026-01-31,已扣除残值'
  assert.equal(check(csv).quote,undefined)
})
test('正文没有明确报价时，网页标题或提问不能当作有效单价',()=>{
  const offer='型号 AX-310 新机报价 89000 元/台，有效至 2026-01-31'
  assert.equal(check('设备详情请另行询价。',offer).quote,undefined)
  assert.equal(check(offer+'？').quote,undefined)
  assert.equal(check(offer,offer).quote?.value,89000)
})
