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
  private question?:{rev:number;thread:string;view?:string;goal:string;question:string;until:number;memoryScope?:string}
  private clearQuestion?:NodeJS.Timeout

  clear(){
    clearTimeout(this.timer)
    this.proposal=undefined
  }
  close(){
    this.clear()
    this.forgetQuestion()
    clearTimeout(this.clearNotes)
    this.notes=undefined
  }
  private forgetQuestion(){
    clearTimeout(this.clearQuestion)
    this.question=undefined
  }
  // An unanswered question belongs to the next decision on this document.
  // It cannot become a successful receipt or augment the user's tool grants.
  rememberQuestion(rev:number,thread:string|undefined,view:string|undefined,goal:string,question:string,memoryScope?:string){
    this.forgetQuestion()
    if(!thread||!safe(goal)||!safe(question)||/@e\d+/u.test(goal+question)||goal.length>180||question.length>350)return
    const keep=15*60_000
    this.question={rev,thread,view,goal,question,until:Date.now()+keep,memoryScope}
    this.clearQuestion=setTimeout(()=>this.forgetQuestion(),keep).unref()
  }
  takeQuestion(rev:number,thread?:string,view?:string,memoryScope?:string){
    const q=this.question
    if(!q||q.rev!==rev||q.thread!==thread||q.view!==view||q.until<=Date.now())return
    this.forgetQuestion()
    // A model's clarification can quote the memory it just saw. Do not
    // replay it unless the same records are still selected and authorized.
    if(q.memoryScope&&q.memoryScope!==memoryScope)return
    return {goal:q.goal,question:q.question}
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
    const keep=60*60_000
    const note={goal:goal.slice(0,180).toWellFormed(),result:result.slice(0,350).toWellFormed()}
    const items=[...this.recent(rev,thread).slice(-7),note]
    this.notes={rev,thread,items,until:Date.now()+keep}
    clearTimeout(this.clearNotes)
    this.clearNotes=setTimeout(()=>{this.notes=undefined},keep).unref()
  }
}
