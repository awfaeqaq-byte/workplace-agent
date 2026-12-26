import type { Client } from '../store.ts'
import type { ReusableMethod } from '../../shared/today.ts'

// Both queries run within the current user's studio scope. Never infer a
// method from a superseded file or the report of a withdrawn investigation.
const trials = `
  WITH trials AS (
    SELECT id, body->>'started' started, body->>'goal' title, body->>'code' program,
           body->'columns' fields, examples, body->>'dataVersion' input_version, body ? 'skill' AS saved
    FROM studio_runs
    WHERE ref IS NULL AND body->>'status' = 'done'
      AND body->>'mode' IN ('agent','author','custom')
      AND NOT (body ? 'issue')
      AND body->>'started' BETWEEN $1 AND $2
      AND length(body->>'code') > 0 AND length(body->>'computed') > 0
      AND length(body->>'dataVersion') > 0
  )`
const period = (at:Date) => [new Date(at.getTime()-30*86400000).toISOString(),at.toISOString()]

export async function reusableMethods(c:Client, at:Date):Promise<ReusableMethod[]> {
  const {rows}=await c.query<ReusableMethod>(trials+`, repeated AS (
      SELECT (array_agg(id ORDER BY started DESC,id))[1] id, max(started) AS at,
             count(DISTINCT input_version)::int AS versions, program
      FROM trials WHERE NOT saved
      GROUP BY program, fields, examples
      HAVING count(DISTINCT input_version) >= 2
    )
    SELECT r.id, t.title, r.at, r.versions
      FROM repeated r JOIN trials t ON t.id=r.id
      WHERE NOT EXISTS (SELECT 1 FROM studio_skills s WHERE s.body->>'body'=r.program)
        AND (SELECT count(*) FROM studio_skills) < 30
      ORDER BY r.at DESC, r.id LIMIT 3`,period(at))
  return rows
}

// Opening an older report must never compare to a future input. Saving the
// method or filling the three slots on Today doesn't erase existing history.
export async function previousTrial(c:Client,at:Date,id:string) {
  const {rows}=await c.query<{id:string;at:string}>(trials+`
    SELECT p.id, p.started AS at
    FROM trials t JOIN trials p ON p.program=t.program AND p.examples=t.examples
      AND p.fields IS NOT DISTINCT FROM t.fields AND p.input_version<>t.input_version
    WHERE t.id=$3::uuid AND p.started<t.started
    ORDER BY p.started DESC,p.id LIMIT 1`,[...period(at),id])
  return rows[0]
}
