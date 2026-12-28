import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempDisposable} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {initSchema,scoped,type Context} from '../server/store.ts'
import {tickCompanion} from '../server/companion/store.ts'
import type {TeamAction,TeamView} from '../shared/team.ts'

test('独立团队 · 代理登录、设备并发消费、授权边界、组织隔离、过期与撤销',async()=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-team-unit-'))
  process.env.NEXUS_DATA_DIR=dir.path
  process.env.NEXUS_PUBLIC_ORIGIN='https://work.example.test'
  delete process.env.NEXUS_LOCAL_REVIEW
  delete process.env.NEXUS_LOCAL_EVAL
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  const {createApi}=await import('../server/api.ts')
  assert.equal(localRoot,dir.path)
  const db=await openCluster()
  assert.equal(db.reused,false)
  const {pool}=db
  await initSchema(pool)
  const app=await createApi(pool,0)
  try{
    function agent(publicHost=false){
      const cookies:Record<string,string>={}
      let rev=publicHost?0:1
      const api=async(path:string,data?:object,expect=200,revision=rev)=>{
        const headers:{[k:string]:string}={'x-session-revision':String(revision),host:'127.0.0.1:17777'}
        if(publicHost){headers.host='work.example.test';headers.origin='https://work.example.test'}
        const r=await app.inject({url:'/v1/'+path,method:data?'POST':'GET',cookies,headers,payload:data})
        assert.equal(r.statusCode,expect,path+' '+(data&&'op'in data?data.op:''))
        for(const cookie of r.cookies){
          if(cookie.name.includes('nexus_team_')&&cookie.value){
            assert.equal(cookie.httpOnly,true)
            assert.equal(cookie.path,'/v1')
            assert.equal(!!cookie.secure,publicHost)
            assert.equal(String(cookie.sameSite).toLowerCase(),'strict')
            assert.ok(!r.body.includes(cookie.value),'设备令牌不应回显')
          }
          if(cookie.value)cookies[cookie.name]=cookie.value
          else delete cookies[cookie.name]
        }
        const res=r.json()
        if(path==='session')rev=res.rev
        return res
      }
      const team=(cmd?:TeamAction,status=200)=>api('team',cmd,status)
      const session=()=>api('session')
      return {api,team,session,cookies}
    }
    const owner=agent(),outsider=agent(),a=agent(true),b=agent(true)
    const demo=await owner.session()
    await outsider.session()
    await a.session()
    await b.session()
    await owner.api('companion',{op:'add',text:'我需要核对演示资料',rev:0})
    const create:TeamAction={op:'create',actor:'boss',name:'独立测试空间',label:'管理员电脑'}
    await a.team(create,403)
    await owner.team(create)
    const profile=await owner.session()
    assert.ok(profile.rev!==demo.rev&&profile.team.owner&&profile.actor==='boss')
    assert.deepEqual((await owner.api('companion')).items,[])
    assert.deepEqual((await owner.api('live')).jobs,[])
    await owner.api('demo/actor',{actor:'director'},404)
    await owner.api('sales',undefined,404)
    await owner.api('flows/meeting',undefined,404)
    await owner.api('team',{op:'invite',actor:'director'},400)
    await owner.team(create,409)
    await owner.api('team',undefined,409,1)
    await owner.team({op:'logout'},409)
    const issued=await owner.team({op:'invite',actor:'lin'})
    const invite=issued.code
    assert.ok(invite.startsWith('NX-'))
    assert.equal((await owner.team()).invites.length,1)
    const rows=await pool.query('SELECT code_hash FROM team_invites')
    assert.notEqual(rows.rows[0].code_hash,invite)
    const use:TeamAction={op:'join',label:'销售工位',code:invite}
    const attempts=await Promise.allSettled([a.team(use),b.team(use)])
    assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1)
    const [sales,spare]=attempts[0].status==='fulfilled'?[a,b]:[b,a]
    const member=await sales.session()
    assert.ok(!member.team.owner&&member.team.secure&&member.actor==='lin')
    await spare.team(use,401)
    await sales.team({op:'invite',actor:'finance'},403)
    await sales.team({op:'recovery'},403)
    await sales.team({op:'revoke',id:profile.team.device},404)
    await owner.team({op:'invite',actor:'lin'},409)
    await owner.api('companion',{op:'add',text:'我需要核对董事会提案',rev:0})
    assert.deepEqual((await sales.api('companion')).items,[])
    const added=await sales.api('companion',{op:'add',text:'我需要复核客户回执',rev:0})
    const configured=await sales.api('companion',{op:'configure',rev:added.rev,settings:{...added.settings,collect:true,recall:true}})
    await tickCompanion(pool,Date.now()+400_000)
    assert.notEqual((await sales.api('companion')).nextAt,configured.nextAt)
    const pair=await sales.team({op:'pair'})
    const v:TeamView=await sales.team()
    assert.ok(v.devices.every(d=>d.actor==='lin'))
    await spare.team({op:'join',code:pair.code,label:'另一台电脑'})
    const spareProfile=await spare.session()
    assert.equal(spareProfile.actor,'lin')
    assert.ok(spareProfile.team.device!==member.team.device)
    assert.equal((await spare.api('companion')).items[0].text,'我需要复核客户回执')
    const row=(await pool.query<Context>('SELECT id AS device,tenant,actor,rev FROM team_devices WHERE id=$1',[spareProfile.team.device])).rows[0]
    await scoped(pool,row,'companion-lin',async c=>{
      assert.equal((await c.query('SELECT * FROM flows')).rowCount,1)
    })
    await assert.rejects(scoped(pool,row,'companion-lin',c=>c.query('SELECT * FROM team_devices')),/permission/i)
    await assert.rejects(scoped(pool,{...row,actor:'boss'},'companion-boss',async()=>true),/撤销/)
    const activeCode=await spare.team({op:'pair'})
    await owner.team({op:'revoke',id:spareProfile.team.device})
    assert.equal((await spare.session()).team,null)
    await spare.api('companion',undefined,401)
    await spare.team({op:'join',code:activeCode.code,label:'失效凭证'},401)
    await assert.rejects(scoped(pool,row,'companion-lin',async()=>true),/撤销/)
    const other=await outsider.team({...create,name:'另一家企业'})
    assert.ok(other.reload)
    await outsider.session()
    await outsider.team({op:'revoke',id:member.team.device},404)
    assert.deepEqual((await outsider.api('companion')).items,[])
    const proof=await owner.team({op:'recovery'})
    assert.ok(proof.code.startsWith('NR-'))
    const pending=await owner.team({op:'invite',actor:'buyer'})
    await owner.team({op:'cancel',id:pending.grant.id})
    await spare.team({op:'join',code:pending.code,label:'取消测试'},401)
    const timeout=await owner.team({op:'invite',actor:'buyer'})
    await pool.query("UPDATE team_invites SET expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1",[timeout.grant.id])
    await spare.team({op:'join',code:timeout.code,label:'到期测试'},401)
    await spare.team({op:'join',code:proof.code,label:'恢复工作站'})
    assert.equal((await spare.session()).team.owner,true)
    assert.equal((await owner.session()).team,null)
    await owner.team({op:'join',code:proof.code,label:'重放测试'},401)
    await owner.team({op:'clear'})
    // Polling services can become ready while invitations are being exercised.
    // The original local identity must still be restored byte for byte.
    const restored=await owner.session()
    assert.ok(['starting','ready'].includes(demo.runtime))
    assert.ok(['starting','ready'].includes(restored.runtime))
    assert.deepEqual(restored,{...demo,runtime:restored.runtime})
    await sales.team({op:'logout'})
    assert.equal((await sales.session()).team,null)
    await spare.team({op:'invite',actor:'lin'},409)
    const returned=await spare.team({op:'invite',actor:'lin',restore:true})
    await sales.team({op:'join',code:returned.code,label:'原岗位复验'})
    const again=await sales.session()
    await pool.query("UPDATE team_devices SET expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1",[again.team.device])
    assert.equal((await sales.session()).team,null)
    await sales.api('live',undefined,401)
  }finally{
    await app.close()
    await db.stop()
  }
})
