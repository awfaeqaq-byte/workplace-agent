// Opt-in model check. The source, example, approved URL and page are synthetic.
// Only the configured model is contacted. Nothing is sent to a business service.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,readFile,rmdir,unlink,writeFile} from 'node:fs/promises'
import {parseEnv} from 'node:util'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {hash,validateCatalog} from '../server/kernel/catalog.ts'
import {selectModel} from '../server/kernel/models.ts'
import {runAgent} from '../server/kernel/agent.ts'

if(process.argv[2]!=='--deepseek'||!process.argv[3])throw Error('请用 --deepseek 指定同一份模型配置文件。')
// Node's --env-file preserves existing shell variables. Read this file as one
// unit to prevent pairing a shell token with a different configured gateway.
const settings=parseEnv((await readFile(process.argv[3],'utf8')).replace(/^\uFEFF/,''))
const {DEEPSEEK_API_KEY:key,DEEPSEEK_MODEL:model,DEEPSEEK_OPENAI_BASE_URL:base}=settings
if(!key||!model||!base)throw Error('请提供 DeepSeek 的模型名、OpenAI 兼容地址和凭据。')
const url=new URL(base)
if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||model.includes(key))
  throw Error('需要无凭据的 HTTPS 模型服务地址和模型名。')
url.pathname=url.pathname.replace(/\/+$/,'')+'/chat/completions'
const tenant='team-'+randomUUID()
const provider={id:'harness-probe',title:'合成资料验证',endpoint:url.href,tenant,model,actors:['lin'],
  secretEnv:'NEXUS_SERVICE_HARNESS_CHECK',thinking:'disabled'}
const config=validateCatalog({models:[provider]},'lin',tenant)
if(config.models.length!==1)throw Error('模型配置未通过校验。')
const dir=await mkdtemp(join(tmpdir(),'nexus-harness-'))
const path=join(dir,'catalog.json')
try{
  await writeFile(path,JSON.stringify(config),{flag:'wx',mode:0o600})
  process.env.NEXUS_INTEGRATIONS=path
  process.env[provider.secretEnv]=key
  const page='https://reports.example.org/brief'
  const value='仓库,发货量\n北仓,17\n北仓,12'
  const input={mode:'agent',model:provider.id,goal:'按仓库合计发货量',source:{kind:'note',text:value},
    examples:[{input:'仓库,发货量\n西仓,7',expected:JSON.stringify([{组:'西仓',合计:7,记录数:1}])}],
    public:{urls:[page],query:'',confirmed:true},external:{profile:hash(config.models[0]),confirmed:true}}
  const trace=[],requests=[]
  const result=await runAgent({input,material:{title:'合成发货表',version:'1',value},
    signal:AbortSignal.timeout(100000),step:async e=>{trace.push(e)},ask:selectModel('lin',input,tenant),
    net:{resolve:async()=> '93.184.216.34',read:async target=>{
      requests.push(target.href)
      assert.equal(target.href,page)
      return {status:200,headers:{'content-type':'text/plain'},body:Buffer.from('行业月报。本期发货量为 81 件，口径涵盖全行业。')}
    }}})
  const adopted=trace.some(e=>e.tool==='review'&&e.status==='ok')
  const evidence=trace.find(e=>e.tool==='evidence')
  console.log(JSON.stringify({model,modelCalls:result.modelCalls,checks:result.checks,computed:JSON.parse(result.computed),
    simulatedPages:requests.length,adopted,citations:result.answer?.match(/\[(?:C|D|P\d+)\]/g),issue:evidence?.detail}))
  assert.deepEqual(requests,[page])
  const plans=trace.filter(e=>e.tool==='plan')
  assert.ok(plans.some(e=>e.status==='ok'))
  assert.equal(result.modelCalls,trace.filter(e=>e.tool==='model').length)
  assert.equal(result.modelCalls,plans.length+1+Number(trace.some(e=>e.tool==='author'))+trace.filter(e=>e.tool==='repair').length)
  assert.ok(result.modelCalls<=10)
  assert.equal(result.checks,1)
  assert.deepEqual(JSON.parse(result.computed),[{组:'北仓',合计:29,记录数:2}])
  assert.equal(adopted,true,'模型草稿未通过逐项核对，已保留原始材料。')
  assert.ok(result.answer.includes('[C]')&&result.answer.includes('[P1]'))
}finally{
  await unlink(path).catch(e=>{if(e.code!=='ENOENT')throw e})
  await rmdir(dir)
}
