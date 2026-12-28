import {randomUUID} from 'node:crypto'
import type {AgentPlan} from './agent-protocol.ts'
import {safe} from './assist.ts'

// One instance per authenticated desktop. The client never supplies a tool
// call, a URL, a command, transcript or page text to the execution endpoint.
export class AgentSession{
  private proposal?:{id:string;rev:number;ticket:string;plan:AgentPlan;thread?:string;until:number}
  private timer?:NodeJS.Timeout
  private notes?:{thread:string;rev:number;items:{goal:string;result:string}[];until:number}
  private clearNotes?:NodeJS.Timeout

  clear(){
    clearTimeout(this.timer)
    this.proposal=undefined
  }
  close(){
    this.clear()
    clearTimeout(this.clearNotes)
    this.notes=undefined
  }
  propose(plan:AgentPlan,rev:number,ticket:string,thread?:string){
    this.clear()
    const id=randomUUID()
    this.proposal={id,plan,rev,ticket,thread,until:Date.now()+45000}
    this.timer=setTimeout(()=>this.clear(),45000).unref()
    return id
  }
  pending(req:{proposal:string;view?:string},rev:number,ticket:string){
    const p=this.proposal
    if(p&&p.id===req.proposal&&p.rev===rev&&p.ticket===ticket&&p.plan.view===req.view&&Date.now()<p.until)
      return {...p.plan,thread:p.thread}
  }
  recent(rev:number,thread?:string){
    const n=this.notes
    return n&&n.thread===thread&&n.rev===rev&&n.until>Date.now()?n.items:[]
  }
  remember(rev:number,thread:string|undefined,goal:string,result:string){
    if(!thread||!safe(goal)||!safe(result))return
    const keep=15*60_000
    const note={goal:goal.slice(0,180).toWellFormed(),result:result.slice(0,350).toWellFormed()}
    const items=[...this.recent(rev,thread).slice(-2),note]
    this.notes={rev,thread,items,until:Date.now()+keep}
    clearTimeout(this.clearNotes)
    this.clearNotes=setTimeout(()=>{this.notes=undefined},keep).unref()
  }
}
