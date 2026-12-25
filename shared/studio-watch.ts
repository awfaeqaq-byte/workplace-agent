// Local only. One consent binds a single named file to one immutable program
// revision. No network, model, automatic write or broadened permission.
export type Observation={
  at:string;trigger:'initial'|'file'|'interval'|'due';version:string;changed:boolean
  digest:string
}
export type StudioWatch={
  id:string;rev:number;name:string;skill:string;skillName:string;skillRev:number;interval:number
  status:'running'|'waiting'|'paused'|'stopped';next?:string;due?:string;dueChecked?:string
  checked:number;quiet:number;changed:number;unread:boolean;history:Observation[]
  issue?:string;output?:string;updated:string
}
export type WatchCommand=
  | {op:'track';key:string;name:string;version:string;skill:string;skillRev:number;interval:number;due?:string;confirmed:true}
  | {op:'stopWatch'|'forgetWatch'|'readWatch';id:string;rev:number}
