import type {ComparisonPair} from './web-comparison.ts'

export const sources={
  auto:'由管家判断',general:'不查网页和业务资料',sales:'客户跟进',meeting:'交期评审',pricing:'运价核算',
  market:'经营分析',oa:'账期协作',supply:'库存核验',bid:'投标跟踪',policy:'政策复核',discovery:'商机发现',
} as const
export type Source=keyof typeof sources
export type Desk=Exclude<Source,'auto'>
export type Ref={id:string;title:string;quote:string}
// Runtime provenance only. Never populate this from a model or from the
// page. The random marker lets the UI retire suggestions, not run actions.
export type WebEvidence={
  scope:'unread'|'results'|'page'|'video'|'videoPage'
  state:'verified'|'choose'|'verification'|'changed'|'incomplete'|'empty'|'login'
  searchSite?:'B 站'|'百度'|'小红书'
  automatic?:true;publicTopic?:string
  summary?:'skipped'|'requested'|'returned'
  available?:number[];selected?:number;canReturn?:true;next?:number
  canCompare?:true;comparison?:ComparisonPair;comparisonQuestion?:true
  marker?:string;epoch?:number
}
export type Step={title:string;detail:string;web?:WebEvidence}
export type Engine={provider?:'codex';state:'cold'|'starting'|'ready'|'generating'|'error'|'missing';model:string;detail:string}
export type Artifact='mail'|'document'|'answer'
export type EditedText={key:string;content:string}
export type Turn={
  key:string; text:string; output:string; desk:Desk; kind:Artifact; title:string;
  refs:Ref[];steps:Step[];elapsed:number;model:string;created:string
  proposal?:{generation:string;rev:number;replaces:boolean}
  saved?:{version:number;content:string}
  workspace?:string
  reminder?:{id:string;remindAt:string}
}
export type Thread={id:string;rev:number;turns:Turn[];expired?:boolean}
// A post-commit note for the sending tab, never part of the model's history.
export type ChatView=Thread&{engine:Engine;memoryIssue?:'full'|'unavailable'}
export type ChatEvent=
 | {type:'browser'}
 | {type:'step';step:Step}
 | {type:'refs';desk:Desk;refs:Ref[]}
 | {type:'start';kind:Artifact;title:string}
 | {type:'token';text:string}
 | {type:'done';view:ChatView}
 | {type:'failure';message:string;expired:boolean}
