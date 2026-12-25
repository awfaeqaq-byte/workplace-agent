import type {Client,Context} from '../store.ts'

// Called within the team identity transaction while the affected device row
// is locked. Jobs already sent keep their no-retry marker. Normal worker
// checkpoints are still authoritative, including after a natural expiry.
export async function revokeStudioDevice(c:Client,owner:Context){
  if(!owner.device)return
  const {rows:[installed]}=await c.query(
    "SELECT to_regclass('public.studio_watches') AS watches,to_regclass('public.studio_runs') AS runs")
  const args=[owner.tenant,'studio-'+owner.actor,owner.device,new Date().toISOString()]
  if(installed.watches)await c.query(`UPDATE studio_watches SET lease=NULL,next_at=NULL,
    body=(body-'output'-'next')||jsonb_build_object('status','paused','unread',true,
      'rev',(body->>'rev')::int+1,'updated',$4::text,
      'issue','授权设备已退出或被撤销。如要继续，请在当前设备重新授权。')
    WHERE tenant=$1 AND scope=$2 AND identity->>'device'=$3 AND next_at IS NOT NULL`,args)
  if(installed.runs)await c.query(`UPDATE studio_runs SET input=NULL,due=NULL,lease=NULL,
    body=(body-'code'-'computed'-'answer')||jsonb_build_object(
      'status','cancelled','updated',$4::text,'rev',(body->>'rev')::int+1,
      'issue','原设备授权已结束，后续动作已停止。')
    WHERE tenant=$1 AND scope=$2 AND identity->>'device'=$3 AND NOT attempted
      AND body->>'status' IN ('approval','running','queued')`,args)
}
