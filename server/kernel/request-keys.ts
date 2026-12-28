import {fail,type Client} from '../store.ts'

type Kind='create'|'track'
type Prior={id:string|null;digest:string|null;request:string;skill?:string}
const cleared=(kind:Kind)=>fail(409,kind==='create'?
  '这条执行记录已清理。请刷新页面，重新核对后发起新委托。':
  '这项自动复算已清理。请重新打开持续复算，核对文件和工具后再授权。')

// Read the key and the still-visible record in one snapshot. A key without a
// record is a refusal, including after a team restore. It carries no content,
// device identity or authority to perform the operation again.
export async function priorRequest(c:Client,kind:Kind,key:string,digest:string|((storedKey:string,storedSkill?:string)=>string)){
  // Legacy watches hashed the original text spelling of the UUID. Prefer an
  // exact match and compare against that spelling even if the retry changed case.
  const {rows:[prior]}=kind==='create'?
    await c.query<Prior>(`SELECT r.id,r.digest,k.request FROM studio_request_keys k LEFT JOIN studio_runs r
      ON r.tenant=k.tenant AND r.scope=k.scope AND r.key=k.request
      WHERE k.kind='create' AND k.request=$1`,[key]):
    await c.query<Prior>(`SELECT w.id,w.digest,w.request,w.body->>'skill' AS skill FROM studio_request_keys k LEFT JOIN studio_watches w
      ON w.tenant=k.tenant AND w.scope=k.scope AND lower(w.request)=k.request::text
      WHERE k.kind='track' AND k.request=$1 ORDER BY (w.request=$2) DESC,w.id LIMIT 1`,[key,key])
  if(!prior)return
  if(!prior.id)return cleared(kind)
  if(prior.digest!==(typeof digest==='string'?digest:digest(prior.request,prior.skill)))fail(409,'相同操作号不能用于不同的委托。')
  return prior.id
}

// Called under the studio owner's advisory lock, in the same transaction
// as the new run/watch. A rejected or rolled-back request consumes no key.
export async function registerRequest(c:Client,tenant:string,scope:string,kind:Kind,key:string){
  const saved=await c.query(`INSERT INTO studio_request_keys(tenant,scope,kind,request)
    VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[tenant,scope,kind,key])
  if(!saved.rowCount)cleared(kind)
}
