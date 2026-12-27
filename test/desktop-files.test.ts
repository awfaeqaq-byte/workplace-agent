import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {link,mkdir,mkdtempDisposable,readFile,stat,symlink,writeFile} from 'node:fs/promises'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {listDesktopFiles,readDesktopFile,writeDesktopFile} from '../server/desktop/files.ts'

const fresh=()=>mkdtempDisposable(join(tmpdir(),'nexus-files-'))
const sample=Buffer.from([0,1,127,128,255])
const unix=process.platform!=='win32'

test('专属文件 · 递归列出中文相对路径，保留原始字节和空文件',async()=>{
  await using dir=await fresh()
  const root=dir.path
  await mkdir(join(root,'月报','初稿'),{recursive:true})
  const nested='月报/初稿/中文 (1).bin'
  await writeFile(join(root,nested),sample)
  await writeDesktopFile(root,'空表.csv',Buffer.alloc(0))
  const files=await listDesktopFiles(root)
  assert.deepEqual(files.sort((a,b)=>a.size-b.size),[{path:'空表.csv',size:0},{path:nested,size:sample.length}])
  assert.deepEqual(await readDesktopFile(root,nested),sample)
  assert.deepEqual(await readDesktopFile(root,'空表.csv'),Buffer.alloc(0))
})

test('专属文件 · 拒绝越界、隐藏项、系统设备和临时目录，导入只能使用单个文件名',async()=>{
  await using dir=await fresh()
  const root=join(dir.path,'work')
  await mkdir(root)
  await writeFile(join(dir.path,'外部.txt'),sample)
  await writeFile(join(root,'.env'),sample)
  const invalid=['','.', '..','../外部.txt',join(dir.path,'外部.txt'),'子目录/../.env','./文件','子目录//文件',
    'C:\\外部.txt','x:stream','..\\外部.txt','NUL.txt','COM1','拖尾.','文件 ','换\n行','空\0字符','.env']
  for(const name of ['.内部','tmp','TEMP']){
    await mkdir(join(root,name))
    await writeFile(join(root,name,'文件'),sample)
    invalid.push(name+'/文件')
  }
  await mkdir(join(root,'子目录'))
  for(const name of invalid){
    await assert.rejects(readDesktopFile(root,name),/路径|文件名/,name)
    await assert.rejects(writeDesktopFile(root,name,sample),/路径|文件名/,name)
  }
  await assert.rejects(writeDesktopFile(root,'子目录/新文件',sample),/文件名/)
  await assert.rejects(readDesktopFile(root,'子目录'),/文件/)
  await assert.rejects(readDesktopFile(root,'无此文件'),e=>e instanceof Error&&e.message.includes('文件')&&!e.message.includes(root))
  assert.deepEqual(await listDesktopFiles(root),[])
})

test('专属文件 · 不跟随文件、子目录或工作区根目录的链接，不接受硬链接',async()=>{
  await using dir=await fresh()
  const root=join(dir.path,'work'),outside=join(dir.path,'outside')
  await mkdir(root)
  await mkdir(outside)
  const source=join(outside,'原件')
  await writeFile(source,sample)
  await link(source,join(root,'硬链接'))
  const alias=join(root,'别名')
  await symlink(outside,alias,unix?'dir':'junction')
  const paths=['硬链接','别名/原件']
  if(unix){
    await symlink(source,join(root,'链接'))
    await symlink(join(outside,'新文件'),join(root,'悬空'))
    paths.push('链接','悬空')
  }
  assert.deepEqual(await listDesktopFiles(root),[])
  for(const name of paths){
    await assert.rejects(readDesktopFile(root,name),/文件|目录/)
    await assert.rejects(writeDesktopFile(root,name,Buffer.alloc(1)),/文件|同名/)
  }
  await assert.rejects(listDesktopFiles(alias),/目录/)
  await assert.rejects(readDesktopFile(alias,'原件'),/目录/)
  await assert.rejects(writeDesktopFile(alias,'新文件',sample),/目录/)
  assert.deepEqual(await readFile(source),sample)
  await assert.rejects(stat(join(outside,'新文件')),{code:'ENOENT'})
})

test('专属文件 · 忽略套接字和命名管道，读取不会阻塞',{skip:!unix,timeout:5000},async()=>{
  await using dir=await fresh()
  execFileSync('mkfifo',[join(dir.path,'pipe')])
  await using socket=createServer()
  socket.listen(join(dir.path,'socket'))
  await once(socket,'listening')
  assert.deepEqual(await listDesktopFiles(dir.path),[])
  for(const name of ['socket','pipe']){
    await assert.rejects(readDesktopFile(dir.path,name),/文件/)
    await assert.rejects(writeDesktopFile(dir.path,name,sample),/同名|文件/)
  }
})

test('专属文件 · 独占创建，不覆盖已有文件或并发导入的文件',async()=>{
  await using dir=await fresh()
  const name='样本 甲.bin'
  const put=()=>writeDesktopFile(dir.path,name,sample)
  const receipts=await Promise.allSettled([put(),put()])
  assert.equal(receipts.filter(r=>r.status==='fulfilled').length,1)
  await assert.rejects(writeDesktopFile(dir.path,name,Buffer.alloc(0)),/同名/)
  assert.deepEqual(await readFile(join(dir.path,name)),sample)
  if(unix)assert.equal((await stat(join(dir.path,name))).mode&0o077,0)
})

test('专属文件 · 允许恰好 8 MiB，拒绝超出一个字节的导入和读取',async()=>{
  await using dir=await fresh()
  const large=Buffer.alloc(8*1024*1024+1,0x61),limit=large.subarray(1)
  await writeDesktopFile(dir.path,'上限',limit)
  assert.ok((await readDesktopFile(dir.path,'上限')).equals(limit))
  await assert.rejects(writeDesktopFile(dir.path,'太大',large),/8 M/)
  await assert.rejects(stat(join(dir.path,'太大')),{code:'ENOENT'})
  await writeFile(join(dir.path,'任务产物'),large)
  await assert.rejects(readDesktopFile(dir.path,'任务产物'),/8 M/)
})

test('专属文件 · 列表条目有上限',async()=>{
  await using dir=await fresh()
  for(let i=0;i<210;i++)await writeFile(join(dir.path,String(i)),sample)
  assert.equal((await listDesktopFiles(dir.path)).length,200)
})

test('专属文件 · 列表和直接读取使用相同的目录深度限制',async()=>{
  await using dir=await fresh()
  const prefix='层/'.repeat(15),visible=prefix+'文件',deep=prefix+'层/文件'
  await mkdir(join(dir.path,prefix,'层'),{recursive:true})
  await writeFile(join(dir.path,visible),sample)
  await writeFile(join(dir.path,deep),sample)
  assert.deepEqual(await listDesktopFiles(dir.path),[{path:visible,size:sample.length}])
  assert.deepEqual(await readDesktopFile(dir.path,visible),sample)
  await assert.rejects(readDesktopFile(dir.path,deep),/路径/)
})
