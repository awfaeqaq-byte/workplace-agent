import type {Actor} from './flows.ts'

export const modes={
  agent:'自主分析',
  summarize:'整理与核查',
  author:'生成分析工具',
  skill:'运行已有工具',
  custom:'试跑自写工具',
  mcp:'调用已连接工具',
} as const
export type Mode=keyof typeof modes
export type InputRef=
  | {kind:'note';text:string}
  | {kind:'file';name:string;version:string}
  | {kind:'job';id:string;rev:number}
export type SkillExample={input:string;expected:string}
export type Intent={
  goal:string; mode:Mode; model:string; source:InputRef
  code?:string; examples?:SkillExample[]
  skill?:{id:string;rev:number}
  remote?:{service:string;tool:string;schema:string;arguments:string}
  external?:{confirmed:true;profile:string}
  public?:{urls:string[];query:string;confirmed:true}
}
export type TaskStatus='queued'|'running'|'approval'|'done'|'failed'|'cancelled'|'unknown'|'reviewed'
export type TraceEntry={at:string;tool:string;title:string;detail:string;status:'ok'|'wait'|'error'|'skip';source?:string}
export type Material={title:string;value:string;version:string}
export type ReportPreview={version:string;at:string;excerpt:string}
// One boundary for both the consent screen and the model's [D] source.
export function reviewExcerpt(value:string){
  return value.length<=4300?value:value.slice(0,4300).toWellFormed()+'…（已截取）'
}
export type Run={
  id:string; rev:number; status:TaskStatus; started:string; updated:string
  goal:string; mode:Mode; model:string; source:string; trace:TraceEntry[]
  summaryOnly?:boolean;answer?:string; issue?:string; code?:string; computed?:string; checks?:number
  artifact?:{name:string;version:string}
  skill?:string; columns?:string[]; dataVersion?:string; approval?:{target:string;tool:string;args:string;expires:string}
  verification?:{outcome:'recorded'|'absent';evidence:string;at:string}
  modelCalls?:number; hint?:string; authorities?:string[]
  /** Computed at read time for the latest eligible trial only. */
  repeatedVersions?:number
  previousTrial?:{id:string;at:string}
}
export type Skill={
  id:string;rev:number;title:string;description:string;body:string;version:string
  columns:string[];checks:number;created:string;enabled:boolean;from?:string;examples?:SkillExample[]
}
export type EngineSpec={id:string;title:string;model:string;location:'local'|'operator'|'builtin';profile:string;host?:string;available:boolean}
export type ServerSpec={id:string;title:string;host:string;ready:boolean;tools:string[]}
export type ToolSpec={name:string;description:string;schema:string;example:string;fingerprint:string}
export type StudioState={
  actor:Actor
  files:{name:string;size:number;version:string}[]
  jobs:{id:string;goal:string;rev:number;summary:string}[]
  watches:import('./studio-watch.ts').StudioWatch[];runs:Run[];skills:Skill[];models:EngineSpec[];servers:ServerSpec[]
  setupIssue?:string
}
export type StudioCommand=
  | {op:'create';key:string;input:Intent}
  | {op:'inspect';service:string}
  | {op:'cancel'|'approve'|'export';id:string;rev:number}
  | {op:'verify';id:string;rev:number;outcome:'recorded'|'absent';evidence:string}
  | {op:'save';id:string;rev:number;title:string;description:string}
  | {op:'toggle';id:string;rev:number;enabled:boolean}
  | {op:'delete';id:string;rev:number}
  | {op:'deleteSkill';id:string;rev:number}
