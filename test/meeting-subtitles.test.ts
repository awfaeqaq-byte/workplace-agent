import assert from 'node:assert/strict'
import test from 'node:test'
import {fragments,identify} from '../shared/meeting-desk.ts'
import {localMinutes} from '../shared/meeting-minutes.ts'
import {statements} from '../shared/meeting-room.ts'
import {parseSubtitles,subtitleTranscript} from '../shared/meeting-subtitles.ts'

const day='2030-01-10'
const at='2030-01-09T20:00:00.000Z'
const teams=['\uFEFFWEBVTT','Kind: captions','Language: zh-CN','',
  'NOTE internal export','测试员：我明天下午一点前核对采购合同。','',
  'STYLE','::cue { color: yellow }','',
  'REGION','id:字幕区','width:80%','',
  '93c21d43-ccaf-1234-9066-2634c286e635/1-0',
  '00:00:03.120 --> 00:00:06.500 align:start position:0%',
  '<v 许宁>我明天下午','三点前核对库存。</v>','',
  '00:00:07.000 --> 00:00:12.000',
  '<v 林岚>我明天上午九点前核对合同。</v> <v 张明>我来整理报告。</v>'].join('\r\n')
const zoom=['1','00:00:01,200 --> 00:00:04,000',
  '林岚：我明天下午','三点前核对库存。','',
  '2','00:00:04,500 --> 00:00:06,900','我来准备清单。','',
  '3','00:00:07,000 --> 00:00:09,000','许宁：我来核对合同。'].join('\n')

test('VTT 的注释、样式、区域、日期和标识符不变成发言或提醒，跨行语音与后续发言人各自对应',()=>{
  assert.deepEqual([...fragments(teams)].map(q=>[q.speaker,q.text,q.time]),[
    ['许宁','我明天下午三点前核对库存。','00:00:03'],
    ['林岚','我明天上午九点前核对合同。','00:00:07'],
    ['张明','我来整理报告。','00:00:07']])
  assert.deepEqual(identify(teams,day).map(i=>[i.owner,i.due]),[
    ['许宁','2030-01-11T15:00'],['林岚','2030-01-11T09:00'],['张明','']])
  assert.deepEqual(statements(teams,at,undefined,new Set()).map(r=>r.owner),['许宁','林岚','张明'])
  assert.doesNotMatch(JSON.stringify(localMinutes(teams,day)),/测试员|93c21d43|yellow|字幕区/)
})

test('SRT 同一时间段内的换行不拆散责任人和期限，下一段的无名声音不会继承前一人',()=>{
  assert.deepEqual(identify(zoom,day).map(i=>[i.owner,i.kind,i.due]),[
    ['林岚','commitment','2030-01-11T15:00'],['','question',''],['许宁','commitment','']])
})

test('同一条内结束的 VTT 说话人标签不外溢，已明确解除的发言人不会被续用',()=>{
  const text='WEBVTT\n\n00:03.000 --> 00:07.000\n<v 许宁>收到。</v>\n我明天十点前核对合同。'
  assert.equal(identify(text,day)[0].owner,'')
  assert.equal(statements(text,at,undefined,new Set())[0].kind,'ask')
})

const wrap=(...cues:string[])=>'WEBVTT\n\n'+cues.join('\n\n')
const cue=(start:number,stop:number,speech:string)=>{
  const point=(n:number)=>'00:'+String(n).padStart(2,'0')+'.000'
  return point(start)+' --> '+point(stop)+'\n'+speech
}
const check=(text:string)=>{
  const report=parseSubtitles(text)
  assert.ok(report)
  return report
}
test('同一人的未完成滚动字幕可补全，真实重复只计一次，不同人说同一句保留各自依据',()=>{
  const words='我明天下午三点前核对合同。'
  const result=check(wrap(cue(1,4,'<v.person 许宁><b>我明天下午</b>'),
    cue(2,5,'<v 许宁>'+words),cue(3,6,'许宁：'+words),cue(4,7,'林岚：'+words)))
  assert.deepEqual([result.cues,result.overlaps,result.duplicates,result.extended],[4,3,1,1])
  assert.deepEqual(identify(subtitleTranscript(result),day).map(i=>i.owner),['许宁','林岚'])
  assert.equal(result.lines[0].time,'00:01')
})

test('同名且不同内容，覆盖整个长句时间的所有声音均要核对，即使明确提到受托人也不能误认作已承诺',()=>{
  const input=wrap(cue(1,12,'许宁：我明天下午三点前核对合同。'),
    cue(2,4,'许宁：由张三负责，下周三17:20前提交方案。'),cue(6,8,'许宁：我明天下午四点前核对合同。'))
  const report=check(input)
  assert.equal(report.uncertain.length,2)
  for(const text of [input,subtitleTranscript(report)]){
    assert.deepEqual(identify(text,day).map(i=>[i.owner,i.kind]),[['','question'],['','question'],['','question']])
    assert.ok(!localMinutes(text,day).items.some(row=>row.kind==='action'))
    assert.ok(statements(text,at,undefined,new Set()).every(r=>r.kind==='ask'))
  }
})

test('无空行的 SRT 只在纯数字编号明确时恢复，编号和日期均不并入任务',()=>{
  const input='1\n00:00:01,000 --> 00:00:05,000\n<b>林岚</b>: 我来核对\n合同。\n3\n00:00:05,000 --> 00:00:09,000\n许宁：我来整理资料。'
  const report=check(input)
  assert.deepEqual(report.gaps,[5])
  assert.equal(subtitleTranscript(report),'[00:00:01] 林岚：我来核对合同。\n[00:00:05] 许宁：我来整理资料。')
  for(const invalid of ['2030-06-05 13:20','93c21d43/1-0']){
    assert.equal(subtitleTranscript(check(input.replace('\n3\n','\n'+invalid+'\n'))),'')
  }
})

test('遇到异常时间轴、错位注释、不一致的语音标签或缺少正文，整份拒绝，不能只写入前半份',()=>{
  const valid=cue(1,2,'许宁：我来核对合同。')
  for(const malformed of [
    'NOTE commentary\n'+cue(3,4,'林岚：我来提交报告。'),
    '00:03.500 --> 00:05.000 我明天三点前核对合同。\n林岚：好的。',
    '00:99.000 --> 01:10.000\n林岚：我来提交报告。',
    '00:04.000 --> 00:03.000\n林岚：我来提交报告。',
    '00:03.000 --> 00:05.000',
    cue(3,4,'<v 林岚>许宁：我来提交报告。</v>'),
    cue(3,4,'<v 许宁'),
    cue(0,1,'林岚：我来提交报告。')
  ]){
    const raw=wrap(valid,malformed)
    assert.equal(subtitleTranscript(check(raw)),'',malformed)
    assert.deepEqual(identify(raw,day),[])
  }
  assert.equal(parseSubtitles('林岚：我来写报告。'),undefined)
  assert.deepEqual(parseSubtitles('林岚：我来写报告。','VTT')?.invalid,[1])
})

test('国际姓名、标签和实体能回读；Unknown Speaker 和 Speaker 2 仅是通道标签',()=>{
  const raw=wrap(cue(1,3,'<v.primary O’Neil, Anne (Ops)><i>我明天下午</i><00:01.500>三点前核对 A &amp; B 合同。</v>'),
    cue(3,5,'Unknown Speaker: 我明天下午三点前核对库存。'),
    cue(5,8,'Speaker 2: 我明天下午三点前提交报告。'))
  const normalized=subtitleTranscript(check(raw))
  assert.match(normalized,/A & B 合同/)
  for(const text of [raw,normalized]){
    assert.deepEqual(identify(text,day).map(i=>i.owner),['O’Neil, Anne (Ops)','',''])
    assert.ok(statements(text,at,undefined,new Set()).slice(1).every(r=>r.kind==='ask'))
  }
})

test('字幕写回原文时，时间、日期和序号不会被识别成责任人，对话标记不属于姓名',()=>{
  const raw=wrap(cue(1,2,'时间：我明天三点前核对合同。'),
    cue(3,4,'会议日期：我来提交报告。'),
    cue(4,6,'序号：我来核对库存。'),
    cue(6,8,'-林岚：我来检查材料。\n—许宁：我来核对清单。'))
  for(const text of [raw,subtitleTranscript(check(raw))]){
    assert.deepEqual([...fragments(text)].map(q=>q.speaker),['','','','林岚','许宁'])
    assert.deepEqual(identify(text,day).map(item=>item.owner),['','','','林岚','许宁'])
  }
})

test('同一份字幕中的长注释可跳过，文件的时间轴和样式不占正文长度',()=>{
  const report=check(wrap('NOTE\n'+'机内导出标记'.repeat(8000),cue(1,5,'林岚：我明天下午三点前核对库存。')))
  assert.equal(report.cues,1)
  assert.equal(subtitleTranscript(report),'[00:01] 林岚：我明天下午三点前核对库存。')
})
