import type {Pool} from 'pg'
import type {ReviewEntry,ReviewFeed} from '../shared/today.ts'
import {canRun} from './kernel/catalog.ts'
import {fail,scoped,setScope,type Context} from './store.ts'

const limit=30

// Read only retained outcomes, on demand. Do not return excerpts, file paths,
// tool parameters, participant names, result buffers or evidence digests.
// Both reads use the same session lock, under the caller's own RLS scopes.
export async function reviewFeed(pool:Pool,s:Context):Promise<ReviewFeed>{
  if(!canRun(s.actor))fail(403,'这个身份不能读取个人工作台。')
  return scoped(pool,s,'live-'+s.actor,async c=>{
    const jobs=await c.query<ReviewEntry>(`
      SELECT j.id, 'live' AS area, j.body->>'goal' AS title, r->>'at' AS at,
        CASE WHEN r->>'receipt' IN ('notice','quiet','initial') THEN r->>'receipt'
             WHEN r#>>'{attention,at}'=r->>'at' THEN 'notice'
             ELSE 'record' END AS decision,
        coalesce(jsonb_array_length(r->'changes'),0)>0 AS changed,
        coalesce(jsonb_array_length(r->'warnings'),0)>0 AS limited
      FROM live_jobs j CROSS JOIN LATERAL jsonb_array_elements(j.body->'runs') r
      WHERE j.body->>'status' IN ('active','running','queued','failed') AND r->>'at' IS NOT NULL
      ORDER BY r->>'at' DESC, j.id LIMIT $1`,[limit+1])
    await setScope(c,s.tenant,'studio-'+s.actor)
    const watches=await c.query<ReviewEntry>(`
      SELECT w.id, 'studio' AS area, w.body->>'skillName' AS title, r->>'at' AS at,
        CASE WHEN r->>'trigger'='due' THEN 'due'
             WHEN r->>'changed'='true' THEN 'notice'
             WHEN r->>'trigger'='initial' THEN 'initial'
             WHEN r->>'trigger' IN ('interval','file') AND r->>'changed'='false' THEN 'quiet'
             ELSE 'record' END AS decision,
        coalesce(r->>'changed'='true',false) AS changed, false AS limited
      FROM studio_watches w CROSS JOIN LATERAL jsonb_array_elements(w.body->'history') r
      WHERE w.body->>'status' IN ('waiting','running') AND r->>'at' IS NOT NULL
      ORDER BY r->>'at' DESC, w.id LIMIT $1`,[limit+1])
    const all=[...jobs.rows,...watches.rows].sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)||a.id.localeCompare(b.id))
    return {actor:s.actor,entries:all.slice(0,limit),more:all.length>limit}
  })
}
