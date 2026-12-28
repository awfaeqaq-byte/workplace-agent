// Installed once in the throwaway cluster. The live UI keeps ten reports, so
// an independent transaction log must retain counts across rotation/restarts.
// No file contents, cookies, access grants, URLs or report text are stored.
export async function installLedger(pool){
  await pool.query(`
    CREATE TABLE endurance_log (
      n bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, job uuid NOT NULL,
      at timestamptz NOT NULL DEFAULT clock_timestamp(), due timestamptz, next_at timestamptz,
      prior text NOT NULL, state text NOT NULL, rev int NOT NULL, checks int NOT NULL,
      receipt text, digest text, version text, recovery text, alert text, review text
    );
    GRANT INSERT ON endurance_log TO nexus_desk;
    CREATE FUNCTION record_endurance() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      INSERT INTO endurance_log(job,due,next_at,prior,state,rev,checks,receipt,digest,version,recovery,alert,review)
      VALUES(NEW.id,OLD.ready_at,NEW.ready_at,OLD.body->>'status',NEW.body->>'status',(NEW.body->>'rev')::int,
        coalesce((NEW.body#>>'{book,checks}')::int,0),NEW.body#>>'{runs,0,receipt}',
        NEW.body#>>'{runs,0,evidence,0,digest}',NEW.body#>>'{runs,0,workVersion}',
        NEW.body#>>'{reviewRecovery,state}',NEW.body#>>'{pendingDue,at}',NEW.body->>'reviewAt');
      RETURN NEW;
    END $$;
    CREATE TRIGGER observe_endurance AFTER UPDATE OF body ON live_jobs FOR EACH ROW
      WHEN ((OLD.body->>'status'='running' OR NEW.body->>'status'='running')
        AND OLD.body->>'rev' IS DISTINCT FROM NEW.body->>'rev') EXECUTE FUNCTION record_endurance();
  `)
}

export async function ledgerSnapshot(pool){
  const {rows:[row]}=await pool.query(`
    SELECT count(*) FILTER (WHERE state='running')::int AS claims,
      count(*) FILTER (WHERE state='active')::int AS reports,
      count(*) FILTER (WHERE state='failed')::int AS failures,
      (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database()) AS sessions,
      (pg_database_size(current_database())/1024)::int AS db_kib
    FROM endurance_log`)
  return row
}

export function distribution(values){
  const sorted=values.toSorted((a,b)=>a-b)
  const percentile=q=>sorted[Math.ceil(sorted.length*q)-1]??null
  return {count:sorted.length,p50:percentile(.50),p95:percentile(.95),max:percentile(1)}
}

// Compare every transition with the independently planned workload. A duplicate
// on one duty cannot compensate for a missed check on another.
export async function reconcile(pool,plans,verify){
  const {rows}=await pool.query('SELECT * FROM endurance_log ORDER BY n')
  const open=new Map(),completed=new Map(),scheduled=new Map(),lag=[],runtime=[]
  const receipts={initial:0,quiet:0,notice:0}
  let concurrent=0,failures=0
  for(const row of rows){
    const plan=plans.get(row.job)
    verify(plan,'unplanned job')
    const label=plan.label+' rev '+row.rev
    if(row.state==='running'){
      verify(!open.has(row.job)&&row.prior!=='running',label+' overlapping claims','duplicates')
      verify(row.due&&row.at>=row.due,label+' early start')
      const delay=row.at-row.due
      verify(delay<=6000,label+' started '+delay+'ms late','timeouts')
      lag.push(delay)
      open.set(row.job,row)
      concurrent=Math.max(concurrent,open.size)
      continue
    }
    const start=open.get(row.job)
    verify(start&&row.rev===start.rev+1&&row.prior==='running',label+' missing claim','omissions')
    open.delete(row.job)
    const elapsed=row.at-start.at
    verify(elapsed>=0&&elapsed<=6000,label+' held for '+elapsed+'ms','timeouts')
    runtime.push(elapsed)
    const count=completed.get(row.job)??0
    if(row.state==='failed'){
      verify(plan.kind==='feed'&&row.recovery==='scheduled'&&row.alert&&row.checks===count,
        label+' unexpected source failure')
      verify(Math.abs(row.next_at-row.at-60_000)<1000,label+' retry deadline')
      failures++
      continue
    }
    verify(row.state==='active'&&row.digest&&Object.hasOwn(receipts,row.receipt),label+' missing evidence','omissions')
    verify(row.checks===count+1,label+' inconsistent check count',row.checks>count+1?'duplicates':'omissions')
    if(plan.kind==='periodic'){
      verify(Math.abs(row.next_at-row.at-60_000)<1000,label+' cadence changed')
      if(count){
        verify(start.prior==='active'&&start.due.getTime()===scheduled.get(row.job),label+' skipped slot','omissions')
        verify(row.receipt==='quiet',label+' repeated notice','duplicates')
      }
      scheduled.set(row.job,row.next_at.getTime())
    }
    if(plan.kind==='file')verify(row.version===plan.versions[count],label+' replayed or out-of-order file','duplicates')
    if(plan.kind==='feed'){
      const expected=plan.retries[count]
      verify(expected&&row.recovery==='recovered'&&row.alert===expected.alert&&row.review===expected.review,
        label+' wrong recovery receipt')
      verify(start.due.getTime()===expected.retry,label+' did not resume the original retry')
    }
    if(plan.kind==='case'&&count)verify(row.receipt==='notice'&&row.alert,label+' missing due notice','omissions')
    receipts[row.receipt]++
    completed.set(row.job,count+1)
  }
  verify(!open.size,'unsettled claims: '+open.size,'omissions')
  verify(concurrent>=2,'no concurrent live duties observed','omissions')
  const delivered={}
  for(const [id,plan] of plans){
    const count=completed.get(id)??0
    verify(count>0&&count===plan.expected,plan.label+' expected '+plan.expected+' reports, got '+count,
      count>plan.expected?'duplicates':'omissions')
    delivered[plan.label]=count
  }
  return {delivered,failures,receipts,concurrent,queueMs:distribution(lag),runMs:distribution(runtime)}
}
