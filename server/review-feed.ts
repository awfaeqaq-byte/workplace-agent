import type {Pool} from 'pg'
import type {BriefRound,BriefSubject,ReviewBriefing,ReviewEntry,ReviewFeed} from '../shared/today.ts'
import {canRun} from './kernel/catalog.ts'
import {briefBounds,type BriefPeriod} from '../shared/briefing-window.ts'
import {fail,scoped,setScope,type Context} from './store.ts'

const limit=30
const subjectsPerArea=100

// The same receipt must be interpreted identically in the log and the brief.
// The fragments are constants, never derived from user-provided text.
const liveDecision=`CASE WHEN r->>'receipt' IN ('notice','quiet','initial') THEN r->>'receipt'
             WHEN r#>>'{attention,at}'=r->>'at' THEN 'notice'
             ELSE 'record' END`
const watchDecision=`CASE WHEN r->>'trigger'='due' THEN 'due'
             WHEN r->>'changed'='true' THEN 'notice'
             WHEN r->>'trigger'='initial' THEN 'initial'
             WHEN r->>'trigger' IN ('interval','file') AND r->>'changed'='false' THEN 'quiet'
             ELSE 'record' END`
const liveScope="j.body->>'status' IN ('active','running','queued','failed')"
const watchScope="w.body->>'status' IN ('waiting','running')"

// Report a small set of review actions rather than embedding the finding,
// supplier name, customer address, meeting quote or a monetary amount.
const liveTopic=`CASE
  WHEN r->>'reviewAt' IS NOT NULL THEN 'due'
  WHEN r#>>'{bid,state}'='candidate' THEN 'bidCandidate'
  WHEN r#>>'{bid,state}'='result' THEN 'bidResult'
  WHEN r#>>'{bid,state}' IN ('withdrawn','review') THEN 'bidHold'
  WHEN r#>>'{policy,stage}' IN ('draft','upcoming') THEN 'policyDraft'
  WHEN r#>>'{policy,stage}' IN ('withdrawn','expired','unavailable','unclear') THEN 'policyHold'
  WHEN r->'policy' IS NOT NULL THEN 'policy'
  WHEN r#>'{discovery,crm}' IS NOT NULL THEN 'crm'
  WHEN r @? '$.discovery.equipmentReview.items[*] ? (@.quoteState == "conflict")' THEN 'quoteConflict'
  WHEN r#>'{discovery,equipmentReview}' IS NOT NULL THEN 'equipment'
  WHEN r#>>'{discovery,economics,mode}'='estimate' THEN 'estimate'
  WHEN r#>>'{discovery,economics,mode}' IN ('partial','optimistic') THEN 'gap'
  WHEN r->>'reassessment' IS NOT NULL THEN 'recheck'
  WHEN r @? '$.discovery.signals[*] ? (@.state == "adverse" || @.state == "opportunity" || @.state == "unusual")' THEN 'signal'
  WHEN r @? '$.discovery.signals[*] ? (@.state == "recovered")' THEN 'recovered'
  WHEN r->'research' IS NOT NULL THEN 'web'
END`

// Read only retained outcomes, on demand. Do not return excerpts, file paths,
// tool parameters, participant names, result buffers or evidence digests.
// Both reads use the same session lock, under the caller's own RLS scopes.
export async function reviewFeed(pool:Pool,s:Context):Promise<ReviewFeed>{
  if(!canRun(s.actor))fail(403,'这个身份不能读取个人工作台。')
  return scoped(pool,s,'live-'+s.actor,async c=>{
    const jobs=await c.query<ReviewEntry>(`
      SELECT j.id, 'live' AS area, coalesce(r->>'goal',j.body->>'goal') AS title, r->>'at' AS at,
        ${liveDecision} AS decision,
        coalesce(jsonb_array_length(r->'changes'),0)>0 AS changed,
        coalesce(jsonb_array_length(r->'warnings'),0)>0 AS limited
      FROM live_jobs j CROSS JOIN LATERAL jsonb_array_elements(j.body->'runs') r
      WHERE ${liveScope} AND r->>'at' IS NOT NULL
      ORDER BY r->>'at' DESC, j.id LIMIT $1`,[limit+1])
    await setScope(c,s.tenant,'studio-'+s.actor)
    const watches=await c.query<ReviewEntry>(`
      SELECT w.id, 'studio' AS area, w.body->>'skillName' AS title, r->>'at' AS at,
        ${watchDecision} AS decision,
        coalesce(r->>'changed'='true',false) AS changed, false AS limited
      FROM studio_watches w CROSS JOIN LATERAL jsonb_array_elements(w.body->'history') r
      WHERE ${watchScope} AND r->>'at' IS NOT NULL
      ORDER BY r->>'at' DESC, w.id LIMIT $1`,[limit+1])
    const all=[...jobs.rows,...watches.rows].sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)||a.id.localeCompare(b.id))
    return {actor:s.actor,entries:all.slice(0,limit),more:all.length>limit}
  })
}

type Projected=Omit<BriefSubject,'rounds'|'prior'>&{entries:(BriefRound|null)[]}
function subject({entries,...item}:Projected):BriefSubject{
  const rounds=entries.filter((v):v is BriefRound=>!!v)
  return {...item,rounds,prior:entries.length-rounds.length}
}

// The detail log is limited globally to 30 rows. Read each retained series
// separately so one noisy job cannot hide a failing or slower one. A null in
// the projection stands only for a prior goal or a different file binding.
export async function reviewBriefing(pool:Pool,s:Context,now=Date.now(),period:BriefPeriod='recent',zone='UTC'):Promise<ReviewBriefing>{
  if(!canRun(s.actor))fail(403,'这个身份不能读取个人工作台。')
  const {at,start}=briefBounds(now,period,zone)
  // Calendar periods include midnight. Preserve the exact rolling window
  // contract (start, now]. Later rounds can hide past ones at the storage cap.
  const values=[start,at,subjectsPerArea+1,period!=='recent']
  return scoped(pool,s,'live-'+s.actor,async c=>{
    const jobs=await c.query<Projected>(`
      SELECT j.id, 'live' AS area, j.body->>'goal' AS title,
        (SELECT count(*)>=10 FROM jsonb_array_elements(j.body->'runs') r
          WHERE r->>'at'>$1 OR ($4 AND r->>'at'=$1)) AS capped,
        CASE WHEN j.body->>'status'='failed' THEN 'failed'
             WHEN j.body->>'status' IN ('queued','running') THEN 'busy' ELSE 'watching' END AS state,
        (SELECT coalesce(jsonb_agg(
          CASE WHEN r->>'sourceEpoch' IS DISTINCT FROM j.body->>'sourceEpoch'
                 OR (r->>'goal' IS NOT NULL AND r->>'goal'<>j.body->>'goal') THEN NULL
          ELSE jsonb_build_object('at',r->>'at','decision',${liveDecision},'topic',${liveTopic},
            'changed',coalesce(jsonb_array_length(r->'changes'),0)>0,
            'limited',coalesce(jsonb_array_length(r->'warnings'),0)>0)
          END ORDER BY r->>'at' DESC),'[]')
         FROM jsonb_array_elements(j.body->'runs') r
         WHERE (r->>'at'>$1 OR ($4 AND r->>'at'=$1)) AND r->>'at'<=$2) AS entries
      FROM live_jobs j WHERE ${liveScope}
      ORDER BY (j.body->>'status'='failed') DESC,j.body#>>'{runs,0,at}' DESC NULLS LAST,j.id LIMIT $3`,values)
    await setScope(c,s.tenant,'studio-'+s.actor)
    const watches=await c.query<Projected>(`
      SELECT w.id, 'studio' AS area, w.body->>'skillName' AS title,
        (SELECT count(*)>=12 FROM jsonb_array_elements(w.body->'history') r
          WHERE r->>'at'>$1 OR ($4 AND r->>'at'=$1)) AS capped,
        CASE WHEN w.body->>'status'='running' THEN 'busy' ELSE 'watching' END AS state,
        (SELECT coalesce(jsonb_agg(
          jsonb_build_object('at',r->>'at','decision',${watchDecision},
            'changed',coalesce(r->>'changed'='true',false),'limited',false)
          ORDER BY r->>'at' DESC),'[]')
         FROM jsonb_array_elements(w.body->'history') r
         WHERE (r->>'at'>$1 OR ($4 AND r->>'at'=$1)) AND r->>'at'<=$2) AS entries
      FROM studio_watches w WHERE ${watchScope}
      ORDER BY w.body#>>'{history,0,at}' DESC NULLS LAST,w.id LIMIT $3`,values)
    const subjects=[jobs,watches].flatMap(v=>v.rows.slice(0,subjectsPerArea).map(subject))
    const more=jobs.rows.length>subjectsPerArea||watches.rows.length>subjectsPerArea
    return {actor:s.actor,start,at,subjects,more}
  })
}
