export const tools=['open','click','fill','press','scroll','back','read','search','list','read_file','write_file','terminal','finish','ask'] as const
export type Tool=typeof tools[number]
// One model-selected action. target is a URL, element reference, key, direction,
// query, filename or a bounded terminal command. value is for fill/write_file.
export type Action={tool:Tool;target:string;value:string}
export type WebAction=Action & {tool:'open'|'click'|'fill'|'press'|'scroll'|'back'|'read'}
export type HumanInput=
  |{type:'click'|'move';x:number;y:number}
  |{type:'drag';x:number;y:number;toX:number;toY:number}
  |{type:'wheel';x:number;y:number;deltaY:number}
  |{type:'key';key:string}
  |{type:'text';text:string}
  |{type:'navigate';url:string}
  |{type:'back'|'forward'|'reload'}
  |{type:'tab'|'closeTab';index:number}
export type FileInfo={name:string;size:number}
// Use the same filename rules for proposals, downloads and actual storage.
const utf8=new TextEncoder()
export const textFile=/^[\p{L}\p{N}_][\p{L}\p{N}_. ()-]{0,94}\.(?:txt|md|json|csv|tsv|log)$/iu
export const fileName=(value:string)=>/^[\p{L}\p{N}_][\p{L}\p{N}_. ()-]{0,104}\.(?:txt|md|json|csv|tsv|log|pdf|docx|xlsx|pptx|png|jpe?g|webp)$/iu.test(value)
  &&!value.includes('..')&&utf8.encode(value).byteLength<=245&&!/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(value)
export type Viewport={url:string;title:string;width:number;height:number;tabs:{title:string;url:string}[];activeTab:number}
export type WorkspaceState=Viewport & {
  id:string;epoch:number; owner:'agent'|'human';mine:boolean
  webStep?:string
  state:'starting'|'idle'|'working'|'paused'|'error'|'closed'
  status:string;steps:{id:number;title:string;detail:string;at:number}[]
  terminal:string;files:FileInfo[];running:boolean
  isolation:string
}
