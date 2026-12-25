import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {Sandbox,fileName,textFile,ready} from '../server/agent/sandbox.ts'

test('隔离工作区 · Windows 文件名及可编辑文本范围',()=>{
  for(const name of ['会议纪要 (1).md','表格_02.csv','文件-2.tsv','产品 2026.12.txt','index.JSON','demo.log']){
    assert.ok(fileName(name),name)
    assert.ok(textFile.test(name),name)
  }
  for(const name of ['报告.docx','统计.xlsx','汇报.pptx','清单.pdf','插图.png','样本.jpg']){
    assert.ok(fileName(name),name)
    assert.ok(!textFile.test(name),name)
  }
  for(const name of ['','../测试.txt','C:\\测试.txt','/work/测试.txt','a..b.txt','空白.txt ','-资料.txt',
    '.hidden.txt','测试.txt.exe','名字\n.txt','con.TXT','Nul.md','lpt2.txt','COM1.csv','名'.repeat(90)+'.txt']){
    assert.equal(fileName(name),false,name)
  }
})

// Opt-in integration test. Both browsers come from Sandbox, with native pipe
// transport only. No HTTP server, live model, profile or external destination.
const enabled=process.platform==='win32'&&process.env.NEXUS_TEST_WSL==='1'
test('隔离工作区 · 两个真实 WSL 沙箱与离线 Chromium',{
  skip:!enabled&&'仅 Windows 设置 NEXUS_TEST_WSL=1 时运行',
  timeout:135000,
},async t=>{
  assert.ok(ready(),'本机缺少已准备好的 WSL 工作区，不能以跳过代替联调成功。')
  const lost:string[]=[]
  const a=new Sandbox(()=>lost.push('A'))
  t.after(()=>a.close())
  const contextA=await a.start()
  const b=new Sandbox(()=>lost.push('B'))
  t.after(()=>b.close())
  const contextB=await b.start()
  await Promise.all([contextA.setOffline(true),contextB.setOffline(true)])
  const name='区域 记录.csv'
  const bytes=Buffer.from('北京,2\n上海,5\n北京,3\n')
  const other=Buffer.from('合肥,9\n')
  await t.test('各自拥有空白 /work，同名文件与并发回执互相隔离',async()=>{
    assert.deepEqual(await Promise.all([a.list(),b.list()]),[[],[]])
    const [one,two]=await Promise.all([a.put(name,bytes),b.put(name,other)])
    assert.deepEqual(one,[{name,size:bytes.length}])
    assert.deepEqual(two,[{name,size:other.length}])
    const [x,y,left,right]=await Promise.all([a.get(name),b.get(name),a.command('pwd'),b.command('pwd')])
    assert.deepEqual(x,bytes)
    assert.deepEqual(y,other)
    assert.equal(left.trim(),'/work')
    assert.equal(right.trim(),'/work')
    await a.put('独立.md',Buffer.from('仅 A 可见'))
    assert.deepEqual(await b.list(),two)
    await assert.rejects(b.get('独立.md'))
    await assert.rejects(a.put(name,Buffer.from('同名应拒绝')),/同名/)
    await assert.rejects(a.put('区域 记录.CSV',Buffer.from('仅大小写不同')),/同名/)
    assert.deepEqual(await a.get(name),bytes)
  })
  await t.test('UTF-8 路径、四段只读管道、算术及常用工具',async()=>{
    assert.match(await a.command('ls /work'),/独立\.md/)
    assert.equal(await a.command('cat "/work/区域 记录.csv"'),bytes.toString())
    assert.equal(await b.command('cat "区域 记录.csv"'),other.toString())
    assert.equal((await a.command('cat "区域 记录.csv" | wc -l')).trim(),'3')
    assert.equal(await a.command('head -n 1 "区域 记录.csv"'),'北京,2\n')
    assert.equal(await a.command('tail -n 1 "区域 记录.csv"'),'北京,3\n')
    assert.equal(await a.command('grep 上海 "区域 记录.csv"'),'上海,5\n')
    assert.equal(await a.command('grep 无匹配 "区域 记录.csv"'),'')
    const counts=await a.command('cat "区域 记录.csv" | cut -d, -f1 | sort | uniq -c')
    assert.match(counts,/2 北京/)
    assert.match(counts,/1 上海/)
    assert.match(await a.command('date -u +%Y'),/^\d{4}\s*$/)
    assert.equal(await a.command('echo 中文可用'),'中文可用\n')
    assert.match(await a.command('du -h 独立.md'),/独立\.md/)
    const hash=createHash('sha256').update(bytes).digest('hex')
    assert.equal((await a.command('sha256sum "区域 记录.csv"')).split(' ')[0],hash)
    assert.equal((await a.command('calc (3 + 4) * 5 - 1 / 2')).trim(),'34.5')
    assert.equal((await a.command('calc 2 + 3 | wc -l')).trim(),'1')
  })
  await t.test('拒绝越界、非授权命令、脚本和非法参数，不接触任何主机文件',async()=>{
    const before=await a.list()
    for(const invalid of ['../越界.txt','/mnt/c/虚构样本.txt','C:\\虚构样本.txt','样本.exe','CON.txt']){
      assert.throws(()=>a.put(invalid,Buffer.from('未写入')),/文件名/)
      await assert.rejects(a.get(invalid),/文件名/)
    }
    assert.throws(()=>a.put('超限.txt',Buffer.alloc(8*1024*1024+1)),/8 MB/)
    assert.throws(()=>a.command(' '),/480/)
    assert.throws(()=>a.command('echo '+'a'.repeat(480)),/480/)
    for(const command of ['ls /','ls ..','ls /mnt','cat /mnt/c/虚构样本.txt','cat /work/../虚构样本.txt']){
      await assert.rejects(a.command(command),/work|单个文件名/)
    }
    for(const command of ['pwd; pwd','echo first\necho second','cat < 独立.md','echo $HOME','whoami',
      'ls --color','head -n10000 独立.md','ls |','pwd | cat | cat | cat | cat','calc 3 / 0',
      'calc 2 ** 3','calc invalid','cat "未闭合']){
      await assert.rejects(a.command(command),Error,command)
    }
    assert.deepEqual(await a.list(),before)
    assert.equal(await a.command('echo 仍可用'),'仍可用\n')
    assert.deepEqual(await b.get(name),other)
  })
  await t.test('二进制传输保留原始字节，终端展示截断不影响文件',async()=>{
    const binary=Buffer.from([0x89,0x50,0x4e,0x47,0,1,2,0x7f,0xff])
    await a.put('合成样本.png',binary)
    assert.deepEqual(await a.get('合成样本.png'),binary)
    // 14,000 bytes deliberately ends partway through a three-byte character.
    const long=Buffer.from('中'.repeat(4700))
    await a.put('长记录.log',long)
    const output=await a.command('cat 长记录.log')
    assert.equal(output,'中'.repeat(Math.floor(14000/3))+'\n〔已截断〕')
    assert.deepEqual(await a.get('长记录.log'),long)
    assert.deepEqual(await b.list(),[{name,size:other.length}])
  })
  await t.test('8 MiB 完整结果可传入下段，多一个字节即拒绝，原件和进程保持正常',async()=>{
    const limit=Buffer.alloc(8*1024*1024,0x61)
    const after=await a.put('上限.log',limit)
    assert.equal(after.find(f=>f.name==='上限.log')?.size,limit.length)
    assert.ok((await a.get('上限.log')).equals(limit))
    await a.put('一个字节.txt',Buffer.from('x'))
    const before=await a.list()
    assert.equal((await a.command('cat 上限.log | wc -c')).trim(),String(limit.length))
    await assert.rejects(a.command('cat 上限.log 一个字节.txt | wc -c'),/结果过大/)
    await assert.rejects(a.command('cat 上限.log 一个字节.txt 独立.md'),/结果过大/)
    assert.equal((await a.command('wc -c 一个字节.txt')).trim(),'1 一个字节.txt')
    assert.deepEqual(await a.list(),before)
    assert.deepEqual(await b.list(),[{name,size:other.length}])
  })
  await t.test('独立无网浏览器只加载内存中的中文页面，输入、点击和截图可用',async()=>{
    const requests:string[]=[]
    for(const context of [contextA,contextB]){
      await context.route('**/*',route=>{requests.push(route.request().url());return route.abort()})
    }
    assert.notEqual(contextA.browser(),contextB.browser())
    const [pageA,pageB]=await Promise.all([contextA.newPage(),contextB.newPage()])
    await pageA.setContent('<!doctype html><meta charset="utf-8"><title>甲区</title>'+
      '<label>查询<input id="q"></label><button onclick="document.querySelector(\'output\').textContent=document.querySelector(\'#q\').value">预览</button><output></output>')
    await pageB.setContent('<!doctype html><meta charset="utf-8"><title>乙区</title><p>独立页面</p>')
    await pageA.getByLabel('查询').fill('合成资料')
    await pageA.getByRole('button',{name:'预览'}).click()
    assert.equal(await pageA.locator('output').innerText(),'合成资料')
    assert.equal(await pageB.locator('body').innerText(),'独立页面')
    assert.equal(pageA.url(),'about:blank')
    assert.equal(pageB.url(),'about:blank')
    assert.deepEqual(pageA.viewportSize(),{width:1120,height:720})
    assert.equal(await pageA.evaluate(()=>navigator.language),'zh-CN')
    const shot=await pageA.screenshot({type:'png'})
    assert.equal(shot.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
    assert.deepEqual(requests,[])
  })
  await t.test('一个工作区关闭后，另一个的文件与页面继续可用',async()=>{
    await a.close()
    await a.close()
    await assert.rejects(a.list(),/不可用|关闭/)
    await assert.rejects(a.start(),/关闭/)
    assert.deepEqual(await b.get(name),other)
    assert.equal(await contextB.pages()[0].title(),'乙区')
    await b.close()
    assert.deepEqual(lost,[])
  })
})
