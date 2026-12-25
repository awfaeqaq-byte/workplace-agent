// Only user-provided archives are read. No public search or account access.
export type BidGrant={confirmed:true;project:string;lot:string;party:string;receipt:string;archive:string}
export const bidColumns='公告编号,版本,项目编号,标段,投标主体,公告类型,发布日期,发布方,原文'
export const receiptFields=['投标回执编号','项目编号','标段','投标主体','投标状态']
export type BidPhase='quiet'|'candidate'|'review'|'withdrawn'|'result'
export const bidPhase:Record<BidPhase,string>={
  quiet:'继续查询',candidate:'候选公示',review:'需要核实',withdrawn:'已暂停',result:'发现明确结果'
}
export type BidRecord={
  no:string;version:string;date:string;publisher:string;row:string;text:string
  kind:'candidate'|'review'|'correction'|'withdrawn'|'result'
  reason:string
}
export const bidKind={candidate:'候选',review:'待核',correction:'更正',withdrawn:'撤销',result:'正式结果'}
export type BidRevision={id:string;version:string;date:string;digest:string;kind:BidRecord['kind'];conflict?:boolean}
export type BidReport={
  state:BidPhase;checked:number;matched:number;duplicates:number;newVersions:number
  records:BidRecord[];archive:string;key:string;reason:string;target:string;index:BidRevision[]
  draft?:string;draftVersion?:string;deadline?:string;due?:boolean
}
export function bidLines(b:BidReport,current=false){
  return ['投标结果核验 · '+bidPhase[b.state],b.archive+' · 共 '+b.checked+' 行，匹配 '+b.matched+' 行。',b.reason,
    ...b.records.flatMap(r=>[r.row+' '+r.no+' / '+r.version+' · '+r.date+' · '+r.publisher,r.text,r.reason]),
    ...(current&&b.draft?['内部私稿 '+b.draftVersion,b.draft]:[]),'仅读取获准档案并备稿。没有提交确认函，也未核验平台回函回执。']
}
