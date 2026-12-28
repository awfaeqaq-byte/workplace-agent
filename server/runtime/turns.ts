import {createHash,randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import type {TurnStatus} from '../../shared/runtime-turn.ts'
import {scoped,fail,type Context} from '../store.ts'

// Short turns own one interactive session. Unlike a live job they cannot
// be reclaimed on restart: the original browser document may no longer exist.
type Submission={id:string;kind:string;input:readonly string[]}
type Row<T extends TurnStatus>=T&{boot:string;fingerprint:string;expired:boolean}
const expired="updated_at <= clock_timestamp()-interval '180 seconds'"
const fields=`id,boot,fingerprint,kind,state,step,${expired} as expired,floor(extract(epoch from updated_at)*1000)::float8 as "updatedAt"`
const digest=(data:Submission)=>createHash('sha256').update(JSON.stringify([data.kind,...data.input])).digest('hex')

export class RuntimeTurns<Task extends TurnStatus=TurnStatus>{
  private pool:Pool
  private actorScope:string
  private boot=randomUUID()
  constructor(pool:Pool,channel:string){
    this.pool=pool
    this.actorScope='turn-'+channel
  }

  private scope(s:Context){
    return this.actorScope+'-'+s.actor+'-'+s.rev
  }
  private status(row:Row<Task>):TurnStatus<Task['kind'],Task['step']>{
    const {id,kind,state,step,updatedAt}=row
    const lost=state==='running'&&(row.boot!==this.boot||row.expired)
    return {id,kind,step,state:lost?'interrupted':state,updatedAt}
  }

  async get(s:Context,id?:string,expected?:Submission){
    return scoped(this.pool,s,this.scope(s),async c=>{
      const {rows}=await c.query<Row<Task>>(`SELECT ${fields} FROM runtime_turns
        WHERE ($1::uuid IS NULL OR id=$1) ORDER BY created_at DESC,id DESC LIMIT 1`,[id??null])
      if(!rows[0])return
      if(expected&&rows[0].fingerprint!==digest(expected))fail(409,'任务编号对应的请求不同，请核对原任务。')
      return this.status(rows[0])
    })
  }

  async recent(s:Context,limit=12){
    const count=Number.isSafeInteger(limit)?Math.max(1,Math.min(limit,50)):12
    return scoped(this.pool,s,this.scope(s),async c=>{
      const {rows}=await c.query<Row<Task>>(`SELECT ${fields} FROM runtime_turns
        ORDER BY created_at DESC,id DESC LIMIT $1`,[count])
      return rows.map(row=>this.status(row))
    })
  }

  async accept(s:Context,data:Submission&{kind:Task['kind']}){
    const fingerprint=digest(data)
    return scoped(this.pool,s,this.scope(s),async c=>{
      const {rows}=await c.query<Row<Task>>(`INSERT INTO runtime_turns(tenant,scope,id,boot,fingerprint,kind)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING ${fields}`,
      [s.tenant,this.scope(s),data.id,this.boot,fingerprint,data.kind])
      if(rows[0])return {task:this.status(rows[0]),replayed:false}
      const prior=await c.query<Row<Task>>(`SELECT ${fields} FROM runtime_turns WHERE id=$1`,[data.id])
      if(prior.rows[0]?.fingerprint!==fingerprint)fail(409,'任务编号对应的请求不同，请核对原任务。')
      return {task:this.status(prior.rows[0]),replayed:true}
    })
  }

  step(s:Context,id:string,step:Task['step']){
    return this.save(s,id,'running',step)
  }
  finish(s:Context,id:string,state:Exclude<Task['state'],'running'>,step?:Task['step']){
    return this.save(s,id,state,step)
  }
  private save(s:Context,id:string,state:Task['state'],step?:Task['step']){
    return scoped(this.pool,s,this.scope(s),async c=>{
      const {rows}=await c.query<Row<Task>>(`UPDATE runtime_turns SET state=$3,
        step=coalesce($4,step),updated_at=clock_timestamp()
        WHERE id=$1 AND boot=$2 AND state='running' AND NOT (${expired}) RETURNING ${fields}`,[id,this.boot,state,step??null])
      if(!rows[0])fail(409,'本轮任务已结束，请查看最新状态。')
      return this.status(rows[0])
    })
  }
}
