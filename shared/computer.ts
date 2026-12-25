import type {FileInfo,WorkspaceState} from './workspace.ts'
export type SavedFile=FileInfo&{version:string}
export type ReportRef=Pick<SavedFile,'name'|'version'>&{line:number}
export type FormValues={reference:string;memo:string}
export type FormPreview=FormValues&{id:string;expires:number;digest:string;report?:ReportRef}
export type FormView={
  offline:boolean;name:string;source:string;destination:string;landing:string;rules:string
  preview?:FormPreview;result?:string;receipt?:string
}
export type ComputerState=WorkspaceState&{persistent?:boolean;fileOnly?:boolean;form?:FormView}
export const operations={sum:'合计',avg:'平均',min:'最小值',max:'最大值',count:'行数',stats:'全量统计'}
export const comparisons={eq:'等于',ne:'不等于',gt:'大于',lt:'小于',gte:'大于等于',lte:'小于等于'}
export type Recipe={
  source:string
  groupBy?:string
  where?:{column:string;test:keyof typeof comparisons;value:string}
  operation:keyof typeof operations
  column?:string
  expression?:string
}
export const maxText=400*1024
export const computerLabel='本机独立工作区 · 持久文件 · 公开只读浏览'
