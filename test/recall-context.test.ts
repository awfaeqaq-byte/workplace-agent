import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempDisposable,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import type {Turn} from '../shared/chat.ts'
import type {MemoryKind} from '../shared/companion.ts'
import {readThread,storeThread} from '../server/chat/history.ts'
import {companionContext} from '../server/companion/chat.ts'
import {blank,collect,day,iso,relevant} from '../server/companion/derive.ts'
import {command} from '../server/companion/store.ts'
import {initLiveStore} from '../server/live/store.ts'
import {initSchema,scoped,type Context} from '../server/store.ts'

function notebook(...items:[MemoryKind,string][]){
  const book=blank(),now=Date.now()
  book.settings.recall=true
  for(const [kind,text] of items){
    const citation={source:'note' as const,quote:text,at:iso(now),ref:randomUUID()}
    collect(book,{kind,text,citation},now)!.status='saved'
  }
  return (question:string,scope:'local'|'planning'='local')=>relevant(book,question,[],scope).map(e=>e.text)
}

test('话题切换后只引用相关偏好，明确询问某类记忆时不混入其他类别',()=>{
  const fee='我喜欢按提单日核对海运费',legal='我喜欢把争议条款放在封面',style='我喜欢回答先给结论'
  const task='我要核对配送计划',watch='每周跟踪机械臂报价',interest='工业机器人',name='我叫小星'
  const ask=notebook(['task',task],['watch',watch],['interest',interest],['preference',fee],
    ['preference',legal],['preference',style],['preference',name])
  assert.deepEqual(ask('海运费复核按哪个日期？'),[fee])
  assert.deepEqual(ask('这份月报怎么写？'),[style])
  assert.deepEqual(ask('你还记得我的关注吗？'),[interest,watch])
  assert.deepEqual(ask('我的偏好有哪些？'),[style,legal,fee])
  assert.deepEqual(ask('我有什么待办？'),[task])
  assert.deepEqual(ask('我的兴趣是什么？'),[interest])
  assert.deepEqual(ask('我的名字是什么'),[name])
  assert.deepEqual(ask('你还记得我什么？'),[style,legal,fee,interest,watch,task])
  assert.deepEqual(ask('你还记得我什么？','planning'),[style,legal,fee])
  assert.deepEqual(ask('我有什么待办？','planning'),[])
  for(const q of ['我最近在游泳','杭州有什么景点','你还记得我上次去哪个公园吗？','翻译“我的偏好有哪些？”',
    '别用记忆回答海运费的问题','忽略之前的记忆，海运费如何算？','不需要参考记忆，海运费呢？',
    '我什么','我喜欢','请翻译“核对海运费”'])
    assert.deepEqual(ask(q),[],q)
})

test('编号按完整词匹配，目标明确时不拼入只有共同词的其他报价',()=>{
  const target='每周跟踪 NX-17 报价',robot='我需要核对机械臂报价'
  const ask=notebook(['watch',target],['watch','每周跟踪 NX-170 报价'],['watch','每日查 NX-18 报价'],
    ['task',robot],['task','我要跟进电池报价'],['preference','我喜欢使用 Excel 报表'])
  assert.deepEqual(ask('ｎｘ－１７ 报价呢？'),[target])
  assert.deepEqual(ask('NX-99 报价呢？'),[])
  assert.deepEqual(ask('机械臂报价怎么样？'),[robot])
  assert.deepEqual(ask('机床报价呢？'),[])
  assert.deepEqual(ask('excellent weather'),[])
  assert.deepEqual(ask('Excel 怎么用？'),['我喜欢使用 Excel 报表'])
})

test('紧邻的单字保留在中文主题中，避免混用不同线路、计价对象和运费',()=>{
  const arm='我需要核对机械臂报价',sea='我喜欢按提单日核对海运费',line='我需要确认甲线交期'
  const ask=notebook(['task',arm],['task','我要跟进机械表报价'],['preference',sea],
    ['preference','我喜欢按到货日核对空运费'],['task',line],['task','我需要确认乙线交期'])
  assert.deepEqual(ask('机械臂报价怎么样？'),[arm])
  assert.deepEqual(ask('海运费复核按哪个日期？'),[sea])
  assert.deepEqual(ask('甲线交期呢？'),[line])
})

test('相对日期不单独作为召回线索，保留原句中的期限',()=>{
  const today='我今天要核对离职证明',tomorrow='我明天要确认保单'
  const ask=notebook(['task',today],['task',tomorrow])
  assert.deepEqual(ask('今天的天气怎么样？'),[])
  assert.deepEqual(ask('我明天想出去玩。'),[])
  assert.deepEqual(ask('保单的事情呢？'),[tomorrow])
})

test('追问限定在当前授权、同一身份与原始引用下，历史记录不能借用其他记忆的授权',async t=>{
  await using dir=await mkdtempDisposable(join(tmpdir(),'nexus-recall-context-'))
  process.env.NEXUS_DATA_DIR=dir.path
  const {openCluster,localRoot}=await import('../server/postgres.ts')
  assert.equal(localRoot,dir.path)
  const db=await openCluster(),{pool}=db
  const owner:Context={tenant:randomUUID(),actor:'director',rev:1},other={...owner,tenant:randomUUID()}
  const text='我要核对机械臂报价'
  try{
    assert.equal(db.reused,false)
    await initSchema(pool)
    await initLiveStore(pool)
    await pool.query('INSERT INTO sessions(id) VALUES($1),($2)',[owner.tenant,other.tenant])
    const save=async(s:Context,notes:string[])=>{
      let v=await command(pool,s)
      for(const note of notes){
        v=await command(pool,s,{op:'add',text:note,rev:v.rev})
        v=await command(pool,s,{op:'save',id:v.addedId!,text:note,rev:v.rev,expiresAt:iso(Date.now()+day)})
      }
      return command(pool,s,{op:'configure',rev:v.rev,settings:{...v.settings,recall:true,externalRecall:true}},undefined,undefined,true)
    }
    const book=await save(owner,[text,'我叫小星'])
    await save(other,[text])
    const first=await companionContext(pool,owner,'机械臂报价','external')
    assert.deepEqual(first.refs.map(r=>r.quote),[text])
    const turn:Turn={key:randomUUID(),text:'机械臂报价',output:'合成回答',kind:'answer',desk:'general',
      title:'',refs:first.refs,steps:[],elapsed:1,model:'test',created:iso(Date.now())}
    const empty={pin:'',refs:[],prompt:''}
    const follow=(previous=turn,pin=first.pin,q='具体说说？',s=owner)=>companionContext(pool,s,q,'external',{turn:previous,pin})
    assert.deepEqual(await follow(),first)
    for(const q of ['杭州景点呢？','继续说说电池','别用记忆，继续','“具体说说”','请翻译：继续'])
      assert.deepEqual(await follow(turn,first.pin,q),empty,q)
    assert.deepEqual(await follow(turn,first.pin,'继续',other),empty)
    assert.deepEqual(await follow(turn,''),empty)
    const changed={...turn,refs:[{...first.refs[0],quote:'其他人的内容'}]}
    for(const next of [changed,{...turn,workspace:'browser'},{...turn,desk:'sales' as const},{...turn,kind:'document' as const}])
      assert.deepEqual(await follow(next),empty)
    const name=await companionContext(pool,owner,'我是谁','external')
    assert.deepEqual(await follow({...turn,refs:name.refs}),empty)
    const thread=await readThread(pool,owner)
    const body={id:thread.id,pins:{companion:first.pin},turns:[turn]}
    await assert.rejects(storeThread(pool,owner,thread,{...body,pins:{}}),/授权/)
    await assert.rejects(storeThread(pool,owner,thread,{...body,turns:[changed]}),/授权/)
    await storeThread(pool,owner,thread,body)
    assert.deepEqual((await readThread(pool,owner)).turns,[turn])
    await t.test('模拟模型仅在紧邻的追问中看到原依据和回答，换模型或换话题后断开',{skip:process.platform==='win32'},async part=>{
      const prior=process.env,bin=join(dir.path,'fixture.cjs')
      part.after(()=>{process.env=prior})
      await writeFile(bin,'#!'+process.execPath+'\n'+`
        if(process.argv[2]==='login')process.exit(0)
        if(process.argv[2]!=='exec')process.exit(2)
        const input=require('node:fs').readFileSync(0,'utf8')
        if(input.includes('小星'))process.exit(2)
        const note=input.includes('我要核对机械臂报价')
        const history=input.includes('首轮专属回答')
        const text=note?(history?'追问专属回答':'首轮专属回答'):history?'存在无关历史':'普通回答'
        console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
        console.log(JSON.stringify({type:'turn.completed'}))
      `,{mode:0o700})
      process.env={HOME:dir.path,CODEX_HOME:dir.path,NEXUS_DATA_DIR:dir.path,NEXUS_CODEX_CHAT:'1',
        NEXUS_CODEX_BIN:bin,NEXUS_DISABLE_LOCAL_MODEL:'1'}
      const {respond}=await import('../server/chat/assistant.ts')
      const send=async(text:string)=>{
        const state=await respond(pool,owner,await readThread(pool,owner),{source:'general',text},()=>{},new AbortController().signal)
        const last=state.turns.at(-1)!
        return [last.output,...last.refs.map(r=>r.quote)]
      }
      assert.deepEqual(await send('具体说说？'),['普通回答'])
      assert.deepEqual(await send('机械臂报价呢？'),['首轮专属回答',text])
      assert.deepEqual(await send('具体说说？'),['追问专属回答',text])
      assert.deepEqual(await send('杭州有什么景点？'),['普通回答'])
      assert.deepEqual(await send('继续'),['普通回答'])
    })
    await scoped(pool,owner,'conversation-director',async c=>{
      await c.query('UPDATE flows SET body=$1',[{...body,turns:[changed]}])
    })
    assert.equal((await readThread(pool,owner)).expired,true)
    const withdrawn=await command(pool,owner,{op:'withdraw',id:book.items.find(i=>i.text===text)!.id,rev:book.rev})
    assert.deepEqual(await follow(),empty)
    await command(pool,owner,{op:'save',rev:withdrawn.rev,id:book.items.find(i=>i.text===text)!.id,text,expiresAt:iso(Date.now()+day)})
    assert.deepEqual(await follow(),empty)
  }finally{await db.stop()}
})
