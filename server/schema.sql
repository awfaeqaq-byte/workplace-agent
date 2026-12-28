-- The local cluster is private to Nexus. No production database URL is read.
DO $$BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='nexus_desk') THEN
  CREATE ROLE nexus_desk NOLOGIN NOSUPERUSER NOBYPASSRLS;
 END IF;
END$$;
CREATE TABLE IF NOT EXISTS sessions(
 id text PRIMARY KEY, actor text NOT NULL DEFAULT 'director',
 rev integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Only the scheduler sees the last turn of a queue. It contains no job
-- history, inputs, device or owner credentials. One row per active scope.
CREATE TABLE IF NOT EXISTS runtime_dispatch(
 tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
 scope text NOT NULL, served_at timestamptz NOT NULL,
 PRIMARY KEY(tenant,scope)
);
REVOKE ALL ON runtime_dispatch FROM PUBLIC,nexus_desk;
CREATE TABLE IF NOT EXISTS flows(
 tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
 scope text NOT NULL, rev integer NOT NULL DEFAULT 1, body jsonb NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(tenant,scope)
);
CREATE TABLE IF NOT EXISTS tasks(
 tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
 scope text NOT NULL DEFAULT 'sales', case_id text NOT NULL DEFAULT 'sales-01',
 generation uuid NOT NULL, revision int NOT NULL DEFAULT 1, lease_epoch int NOT NULL DEFAULT 0,
 expires_at timestamptz, sim_min int NOT NULL, due_at int, status text NOT NULL,
 pending text[] NOT NULL DEFAULT ARRAY[]::text[], playback_at timestamptz,
 body jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant,scope,case_id)
);
CREATE INDEX IF NOT EXISTS tasks_work ON tasks(expires_at,playback_at)
 WHERE cardinality(pending)>0 OR playback_at IS NOT NULL OR due_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS evidence(
 tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, scope text NOT NULL DEFAULT 'sales',
 generation uuid NOT NULL, id text NOT NULL, version int NOT NULL, body jsonb NOT NULL,
 PRIMARY KEY(tenant,scope,generation,id,version)
);
CREATE TABLE IF NOT EXISTS drafts(
 tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, scope text NOT NULL DEFAULT 'sales',
 generation uuid NOT NULL, id text NOT NULL, owner_id text NOT NULL,
 sources text NOT NULL, version int NOT NULL DEFAULT 1,
 active boolean NOT NULL DEFAULT true, content text NOT NULL, reviewed boolean NOT NULL DEFAULT false,
 PRIMARY KEY(tenant,scope,generation,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_live_draft ON drafts(tenant,scope,generation) WHERE active;
CREATE TABLE IF NOT EXISTS activity(
 tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, scope text NOT NULL,
 seq bigserial PRIMARY KEY, generation uuid, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 at_min int, kind text NOT NULL, title text NOT NULL, detail text NOT NULL, extra jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS activity_stream ON activity(tenant,scope,generation,seq DESC);
CREATE TABLE IF NOT EXISTS deliveries(
 tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, scope text NOT NULL,
 ref text NOT NULL, payload jsonb NOT NULL, created_at timestamptz DEFAULT clock_timestamp(),
 PRIMARY KEY (tenant,scope,ref)
);
CREATE TABLE IF NOT EXISTS meeting_archive(
 tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, scope text NOT NULL,
 id uuid NOT NULL, day text NOT NULL, title text NOT NULL, content text NOT NULL,
 at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(tenant,scope,id)
);
-- Optional attribution only. Older clients and existing rows remain valid.
ALTER TABLE meeting_archive ADD COLUMN IF NOT EXISTS source jsonb;
-- Short interactive turns. Persist no screen, text, session ticket or URL.
CREATE TABLE IF NOT EXISTS runtime_turns(
 tenant text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, scope text NOT NULL,
 id uuid NOT NULL, boot uuid NOT NULL, fingerprint text NOT NULL, kind text NOT NULL,
 state text NOT NULL DEFAULT 'running', step text NOT NULL DEFAULT 'accepted',
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(tenant,scope,id)
);
CREATE INDEX IF NOT EXISTS runtime_recent ON runtime_turns(tenant,scope,created_at DESC);
DO $$DECLARE rel text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['flows','tasks','drafts','activity','evidence','deliveries','meeting_archive','runtime_turns'] LOOP
   EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',rel);
   EXECUTE format('DROP POLICY IF EXISTS scoped_session ON %I',rel);
   EXECUTE format('CREATE POLICY scoped_session ON %I FOR ALL TO nexus_desk
    USING(tenant=current_setting(''nexus.tenant'',true) AND scope=current_setting(''nexus.scope'',true))
    WITH CHECK(tenant=current_setting(''nexus.tenant'',true) AND scope=current_setting(''nexus.scope'',true))',rel);
   EXECUTE format('GRANT SELECT,INSERT,UPDATE ON %I TO nexus_desk',rel);
 END LOOP;
END$$;
GRANT DELETE ON meeting_archive TO nexus_desk;
GRANT USAGE ON SEQUENCE activity_seq_seq TO nexus_desk;
