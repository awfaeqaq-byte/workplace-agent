import assert from 'node:assert/strict'
import test from 'node:test'
import {link,mkdir,mkdtempDisposable,readdir,symlink,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {desktopPlan} from '../server/desktop/plan.ts'
import {queryDesktop} from '../server/desktop/query.ts'

const signal=new AbortController().signal
const fresh=()=>mkdtempDisposable(join(tmpdir(),'nexus-desktop-query-'))
const infer=(action:string,value='')=>async()=>JSON.stringify({action,value,summary:'未经核实的模型结论'})

test('云电脑 · 模型直接查询工作文件，结果由本机计算，不执行 shell 或采信模型输出',async()=>{
  await using dir=await fresh()
  await mkdir(join(dir.path,'数据'))
  const path='数据/对账 01.csv'
  const bytes=Buffer.from('款项\r\n123\r\n未经授权的内文')
  await writeFile(join(dir.path,path),bytes)
  await writeFile(join(dir.path,'空.txt'),'')
  await writeFile(join(dir.path,'.env'),'SECRET')
  const list=await desktopPlan('看看工作目录',signal,infer('list'))
  assert.equal(list.action,'list')
  const summary=await queryDesktop(dir.path,{action:list.action,value:list.value},signal)
  assert.match(summary,/2 个文件/)
  assert.match(summary,/对账 01.csv/)
  assert.doesNotMatch(summary,/SECRET|\.env|内文|模型结论/)
  const query=await desktopPlan('统计 '+path+' 的文本行数',signal,infer('stats',path))
  assert.equal(query.action,'stats')
  assert.equal(await queryDesktop(dir.path,{action:query.action,value:query.value},signal),path+' · 3 行 · '+bytes.length+' 字节')
  assert.equal(await queryDesktop(dir.path,{action:'stats',value:'空.txt'},signal),'空.txt · 0 行 · 0 字节')
  const total=await queryDesktop(dir.path,{action:'stats',value:''},signal)
  assert.match(total,new RegExp('2 个文件.*'+bytes.length+' 字节'))
  assert.doesNotMatch(total,/对账|内文/)
  assert.deepEqual(await readdir(dir.path).then(items=>items.sort()),['.env','数据','空.txt'].sort())
})

test('云电脑 · 查询参数只接受数据文件，不解释命令、不跟随链接、不回显越界路径',async()=>{
  await using dir=await fresh()
  const work=join(dir.path,'work')
  await mkdir(work)
  const source=join(dir.path,'outer.txt')
  await writeFile(source,'SECRET')
  await link(source,join(work,'hard.txt'))
  if(process.platform!=='win32')await symlink(source,join(work,'link.txt'))
  for(const path of ['../outer.txt',source,'http://example.org/file.txt','.env','passwd.txt','credentials.json','id_rsa',
    'data.csv;touch x.txt','$(touch y).txt','data.csv\nls','link.txt','hard.txt']){
    await assert.rejects(queryDesktop(work,{action:'stats',value:path},signal),err=>err instanceof Error&&!err.message.includes(source),path)
  }
  await assert.rejects(desktopPlan('列出文件',signal,infer('list','ls; touch z')))
  await assert.rejects(queryDesktop(work,{action:'list',value:''},AbortSignal.abort()),{name:'AbortError'})
  assert.deepEqual(await readdir(work).then(items=>items.sort()),process.platform==='win32'?['hard.txt']:['hard.txt','link.txt'])
  const script='python3 -c "print(42)"'
  assert.deepEqual(await desktopPlan('准备 Python 脚本',signal,infer('run',script)),{action:'run',value:script,summary:'未经核实的模型结论'})
})

test('会话只读计算 · 真正的 Mac 沙箱可以读明文工作资料，不能改写、读取隐藏项或凭据',{skip:process.platform!=='darwin'},async()=>{
  const {runLocalCommand}=await import('../server/desktop/runner.ts')
  await using dir=await fresh()
  const root=dir.path
  await writeFile(join(root,'数据.csv'),'100\n200')
  await writeFile(join(root,'password.txt'),'PRIVATE')
  await writeFile(join(root,'.env'),'PRIVATE')
  await writeFile(join(root,'$config.bin'),'PRIVATE')
  const run=async(command:string)=>{
    let output=''
    const result=await runLocalCommand(root,command,signal,text=>{output+=text},5000,true)
    return {output,code:result.code}
  }
  assert.deepEqual(await run("python3 -c 'print(sum(map(int,open(\"数据.csv\"))))'"),{code:0,output:'300\n'})
  for(const command of ['touch new.txt','rm 数据.csv','echo oops > 数据.csv','cat .env','cat password.txt',"cat '$config.bin'","cat /private/etc/hosts"]){
    const result=await run(command)
    assert.notEqual(result.code,0,command)
    assert.doesNotMatch(result.output,/PRIVATE/)
  }
  assert.deepEqual(await run('cat 数据.csv'),{code:0,output:'100\n200'})
})
