export type PolicyInput={scope:string;text:string}
export type PolicyStatus='draft'|'upcoming'|'dated'|'expired'|'withdrawn'|'unclear'|'unavailable'
export type PolicyLine={ref:string;text:string}
export type PolicyClause={
  id:string;topic:string;source:PolicyLine;internal:PolicyLine[]
  state:'conflict'|'missing'|'review'|'similar';reason:string
  draft?:string;proof:string
}
export type PolicyReport={
  version:string;stage:PolicyStatus;focus:string;scope?:string;effective?:string;validThrough?:string
  stageLine?:string;limitations:string[];counter:string[];clauses:PolicyClause[];changed:string[]
}
export type PolicyReview={
  version:string;clause:string;action:'checked'|'outside'|'request'|'reopened';reason:string;at:string
}
export const policyStages={
  draft:'征求意见或草案',upcoming:'尚未到原文所示日期',dated:'已到原文所示日期',
  expired:'已过原文所示有效期',withdrawn:'存在撤销或废止线索',unclear:'待确认版本与日期',unavailable:'本次未读取到原文'
}
export const policyLabels={conflict:'表述冲突',missing:'未定位对应条文',review:'需人工比对',similar:'文字相近'}
export const policyDecisions={checked:'已核对文字',outside:'本人判断不适用',request:'需补证',reopened:'重新核查'}
export function policyLines(p:PolicyReport,reviews:PolicyReview[]=[]){
  return [
    '政策与制度核查 · '+p.version+' · '+policyStages[p.stage],
    '本部门业务 '+p.focus,'原文范围 '+(p.scope||'未明确'),'时间依据 '+(p.stageLine||'待核实'),
    ...p.changed,...p.limitations,...p.counter,
    ...p.clauses.flatMap(c=>[
      c.source.ref+' · '+c.topic+' · '+policyLabels[c.state]+'　'+c.reason,c.source.text,
      ...c.internal.map(s=>s.ref+' '+s.text),...(c.draft?[c.draft]:[]),c.proof,
      ...reviews.filter(r=>r.version===p.version&&r.clause===c.id).map(r=>r.at+' '+policyDecisions[r.action]+' '+r.reason)
    ])
  ]
}
