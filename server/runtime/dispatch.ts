import type {QueryResultRow} from 'pg'
import type {Client} from '../store.ts'

// Identifiers are private constants. Both lanes retain their own lease,
// eligibility and revocation checks. No business operation runs in this query.
const queues={
  live:{table:'live_jobs',due:'ready_at',fields:'j.id,j.tenant,j.scope,j.work_binding'},
  studio:{table:'studio_runs',due:'due',fields:'j.*'}
}

// A previously served scope moves behind older work still owed to others.
// An idle scope has no saved credit, so new arrivals cannot endlessly jump
// the queue. Ranking within each scope keeps simultaneous claimers from
// simply taking the next item in the same backlog when another role is due.
export async function pickDue<Row extends QueryResultRow>(c:Client,lane:keyof typeof queues):Promise<Row|undefined>{
  const {table,due,fields}=queues[lane]
  const result=await c.query<Row>(`
    WITH due_rows AS (
      SELECT id,row_number() OVER(PARTITION BY tenant,scope ORDER BY ${due},id) AS position
      FROM ${table} WHERE ${due}<=statement_timestamp()
    ), picked AS MATERIALIZED (
      SELECT ${fields}
      FROM due_rows r JOIN ${table} j ON j.id=r.id
      LEFT JOIN runtime_dispatch d ON d.tenant=j.tenant AND d.scope=j.scope
      WHERE j.${due}<=statement_timestamp()
      ORDER BY r.position,
        greatest(j.${due},CASE WHEN d.served_at<=statement_timestamp() THEN d.served_at END),
        j.${due},j.id
      LIMIT 1 FOR UPDATE OF j SKIP LOCKED
    ), advance AS (
      INSERT INTO runtime_dispatch(tenant,scope,served_at)
      SELECT tenant,scope,clock_timestamp() FROM picked
      ON CONFLICT(tenant,scope) DO UPDATE SET served_at=clock_timestamp()
    )
    SELECT * FROM picked`)
  return result.rows[0]
}
