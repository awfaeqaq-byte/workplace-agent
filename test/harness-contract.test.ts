import test from 'node:test'
import assert from 'node:assert/strict'
import {investigate,type RoundInput,type Tools} from '../server/harness.ts'
import type {Evidence} from '../shared/sales.ts'

function outsideDemo(){
  const subject='MFR-82',project='PX-314',customerId='H-803'
  const input:RoundInput={
    goal:'核实新客户记录并拟一份私稿',at:900,caseId:'factory',caseRevision:1,scope:project,previous:[],triggers:['查证'],
    catalog:{[project]:{label:'包装工段',materials:{sorter:'分拣单元'}}},signer:'赵敏',
  }
  const base={confirmed:true,subject,line:3,version:7,at:880}
  const notice:Evidence={...base,id:'press-86',source:'招采简报',title:'产能调整',project,
    quote:'垣海（MFR-82）计划扩建包装工段，设备清单仍待确认。'}
  const customer:Evidence={...base,id:customerId,source:'区域名册',title:'垣海',
    quote:'本人负责垣海（MFR-82），客户编号 H-803。'}
  const inquiry:Evidence={...base,id:'ticket-106',source:'询盘',title:'规格确认',project,material:'sorter',product:'分拣单元',
    quote:'客户 H-803（MFR-82）曾就包装工段分拣单元询价，项目 PX-314，物料编码 sorter。'}
  const drafts:string[]=[],calls:string[]=[]
  const tools:Tools={
    readPublic:async()=>{calls.push('notice');return notice},
    readOwn:async(kind,target)=>{
      calls.push(kind)
      if(kind==='customer'){
        assert.equal(target,undefined)
        return customer
      }
      assert.deepEqual(target,{subject,customerId,project})
      return inquiry
    },
    saveDraft:async (content,evidence)=>{
      drafts.push(content)
      assert.deepEqual(evidence,[notice,customer,inquiry])
      evidence[0].quote='修改副本'
      return 'private-37'
    },
  }
  return {input,tools,drafts,calls,notice,inquiry}
}
const signal=new AbortController().signal
test('自定义项目与物料目录 · 查询键、建议、私稿、签名和引用均取自本次委托',async()=>{
  const {input,tools,calls,drafts,notice}=outsideDemo()
  const result=await investigate(input,tools,signal)
  assert.equal(result.status,'review')
  assert.deepEqual(calls,['notice','customer','inquiry'])
  assert.match(result.suggestion!,/包装工段分拣单元/)
  assert.equal(result.draft,'private-37')
  assert.equal(drafts.length,1)
  assert.match(drafts[0],/包装工段分拣单元[^]*赵敏$/)
  assert.doesNotMatch(drafts[0],/输送机|号线|远川|林岚/)
  assert.equal(result.evidence[0].quote,notice.quote)
  assert.match(notice.quote,/垣海/)
})
test('只查证 · 读取期间改变授权对象和目录不能扩大本轮可执行范围',async()=>{
  const {input,tools,drafts,notice}=outsideDemo()
  input.evidenceOnly=true
  tools.readPublic=async()=>{
    delete input.evidenceOnly
    delete input.catalog
    return notice
  }
  const result=await investigate(input,tools,signal)
  assert.equal(result.status,'review')
  assert.equal(result.draft,undefined)
  assert.deepEqual(drafts,[])
})
test('缺少授权目录时不推测项目，不访问客户或询价',async()=>{
  const {input,tools,calls}=outsideDemo()
  delete input.catalog
  const result=await investigate(input,tools,signal)
  assert.equal(result.status,'waiting')
  assert.deepEqual(calls,['notice'])
})
test('公告里明确标注了另一项目编号，读取名册前停止',async()=>{
  for(const ref of ['项目编号 PX-999','项目 ID：PX-999','项目 PX-999']){
    const {input,tools,calls,notice}=outsideDemo()
    notice.quote='垣海（MFR-82）计划扩建包装工段，'+ref+'。'
    const result=await investigate(input,tools,signal)
    assert.deepEqual(calls,['notice'])
    assert.equal(result.status,'waiting')
    assert.equal(result.evidence[0].confirmed,false)
  }
})
test('已知项目编号可以和主体编号同时出现，保留目录对象间的中文连接词',async()=>{
  const {input,tools,notice,inquiry}=outsideDemo()
  notice.quote='垣海（MFR-82）计划扩建包装工段（PX-314），项目 ID：PX-314。'
  inquiry.quote='客户 H-803（MFR-82）曾就包装工段的分拣单元询价，项目 PX-314，物料编码 sorter。'
  const result=await investigate(input,tools,signal)
  assert.equal(result.status,'review')
  assert.equal(result.evidence[0].quote,notice.quote)
  assert.equal(result.evidence[2].quote,inquiry.quote)
})
test('保存未返回实际回执时不得交付成功状态',async()=>{
  const {input,tools}=outsideDemo()
  tools.saveDraft=async()=> ' '
  await assert.rejects(investigate(input,tools,signal),/有效回执/)
})

test('替换企业、目录、授权与资料状态后仍遵守读取顺序，只在满足全部条件时写稿',async()=>{
  const projects=[
    ['PLT-12','焊接车间','weld_station','激光焊台'],
    ['F-407','冷链二区','insulated','保温门'],
    ['M-Q8','喷涂工段','curing','固化炉'],
    ['H82','罐装车间','weigh','动态秤'],
    ['S7','车身工段','fixture','定位夹具'],
  ]
  const catalog=Object.fromEntries(projects.map(([id,label,code,name])=>[id,{label,materials:{[code]:name}}]))
  const modes=['valid','no-tool','other-subject','withdrawn','unknown-material','future','other-project','missing']
  for(const [i,[project,label,material,product]] of projects.entries()){
    const subject='CO-'+(700+i),customerId='ACCT-'+(510+i)
    for(const evidenceOnly of [false,true])for(const mode of modes){
      const base={subject,at:800,version:1,confirmed:true,line:30}
      const notice={...base,id:'press-'+i,title:'产能变动',source:'工业园公示',project,
        quote:'光岚工业（'+subject+'）计划扩建'+label+'，预计明年投用。'}
      const customer={...base,id:customerId,title:'客户档案',source:'经办名册',
        quote:'本人负责光岚工业（'+subject+'），客户编号 '+customerId+'。'}
      const inquiry={...base,id:'price-'+i,title:label+product,source:'历史问价',project,material,product,
        quote:'客户 '+customerId+'（'+subject+'）曾就'+label+product+'询价，项目 '+project+'，物料编码 '+material+'。'}
      if(mode==='other-subject')customer.subject='OTHER-'+i
      if(mode==='withdrawn')notice.quote+='本项目已撤回。'
      if(mode==='unknown-material')inquiry.material='unknown'
      if(mode==='future')customer.at=901
      if(mode==='other-project')inquiry.project=projects[(i+1)%projects.length][0]
      const calls:string[]=[]
      const tools:Tools={
        readPublic:async()=>{calls.push('notice');return notice},
        readOwn:async(kind,key)=>{
          calls.push(kind)
          if(kind==='customer')return customer
          assert.deepEqual(key,{customerId,subject,project})
          return mode==='missing'?undefined:inquiry
        },
      }
      if(mode!=='no-tool')tools.saveDraft=async text=>{
        calls.push('write')
        assert.ok(text.includes(label+product))
        return 'draft-'+i
      }
      const result=await investigate({caseId:'p'+i,caseRevision:1,at:900,previous:[],goal:'跟进扩建',
        scope:project,catalog,evidenceOnly,triggers:[]},tools,signal)
      const positive=mode==='valid'||mode==='no-tool'
      const expected=['notice']
      if(mode!=='withdrawn')expected.push('customer')
      if(!['withdrawn','other-subject','future'].includes(mode))expected.push('inquiry')
      if(mode==='valid'&&!evidenceOnly)expected.push('write')
      const context=[project,mode,evidenceOnly,result.reason].join(' ')
      assert.deepEqual(calls,expected,context)
      assert.equal(result.status,positive?'review':'waiting',context)
      assert.equal(result.draft,expected.includes('write')?'draft-'+i:undefined,context)
      if(positive)assert.ok(result.suggestion?.includes(label+product),context)
    }
  }
})
