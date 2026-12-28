import type {Pool} from 'pg'
import {tx} from '../store.ts'

// The same row may be written by HTTP, a scheduler, a crash recovery or a
// cascade. Signal invalidation in its transaction. Payloads identify only a
// routing scope. PostgreSQL coalesces identical notifications at COMMIT.
export async function initTaskChanges(pool:Pool){
  await tx(pool,c=>c.query(`
    CREATE OR REPLACE FUNCTION nexus_task_changed() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE item record; destination text;
    BEGIN
      IF TG_OP='DELETE' THEN item:=OLD; ELSE item:=NEW; END IF;
      IF TG_TABLE_NAME='live_handoffs' THEN
        -- A preview is private. An update to the sender's private review
        -- must not disclose its existence or timing to the recipient.
        IF item.expires<=clock_timestamp() THEN RETURN NULL; END IF;
        IF item.status IN ('preview','withdrawn') AND
          (TG_OP<>'UPDATE' OR OLD.status IN ('preview','withdrawn')) THEN RETURN NULL; END IF;
        IF TG_OP='UPDATE' AND OLD.status=NEW.status THEN
          IF OLD.review IS NOT DISTINCT FROM NEW.review AND OLD.rev=NEW.rev THEN RETURN NULL; END IF;
        ELSE
          PERFORM pg_notify('nexus_changes',json_build_object(
            'tenant',item.tenant,'scope','runtime-'||item.recipient)::text);
        END IF;
        destination:='runtime-'||item.sender;
      ELSIF TG_TABLE_NAME='runtime_turns' THEN
        IF item.scope NOT LIKE 'turn-desktop-%' THEN RETURN NULL; END IF;
        IF TG_OP='UPDATE' AND OLD.state=NEW.state AND OLD.step=NEW.step THEN RETURN NULL; END IF;
        destination:=item.scope;
      ELSE
        IF TG_TABLE_NAME='bridge_out' THEN
          IF item.message='' AND (TG_OP<>'UPDATE' OR OLD.message='') THEN RETURN NULL; END IF;
          IF TG_OP='UPDATE' AND OLD.rev=NEW.rev AND OLD.status=NEW.status AND
            (OLD.message='')=(NEW.message='') THEN RETURN NULL; END IF;
        ELSIF TG_OP='UPDATE' THEN
          -- Lease renewals and file heartbeat updates do not change the view.
          IF (OLD.body->>'rev') IS NOT DISTINCT FROM (NEW.body->>'rev')
            AND (OLD.body->>'status') IS NOT DISTINCT FROM (NEW.body->>'status') THEN RETURN NULL; END IF;
        END IF;
        IF item.scope NOT LIKE 'live-%' AND item.scope NOT LIKE 'studio-%' THEN RETURN NULL; END IF;
        destination:='runtime-'||substr(item.scope,strpos(item.scope,'-')+1);
      END IF;
      PERFORM pg_notify('nexus_changes',json_build_object('tenant',item.tenant,'scope',destination)::text);
      RETURN NULL;
    END $$;
    DO $$DECLARE rel text;
    BEGIN
      FOREACH rel IN ARRAY ARRAY['live_jobs','live_handoffs','studio_runs','studio_watches','bridge_out','runtime_turns'] LOOP
        EXECUTE format('CREATE OR REPLACE TRIGGER runtime_change AFTER INSERT OR UPDATE OR DELETE ON %I
          FOR EACH ROW EXECUTE FUNCTION nexus_task_changed()',rel);
      END LOOP;
    END $$;
  `))
}
