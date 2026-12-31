// No network or workspace server. A standalone production bundle is injected
// into an offline browser context and gets only the synthetic workbook bytes.
import assert from 'node:assert/strict'
import {readFile, mkdir} from 'node:fs/promises'
import {build} from 'vite'
import {chromium} from 'playwright'
import {workbook, workbookParts, inline, zip} from './workbook-fixture.ts'
import {nxSelectOption} from './nexus-select.mjs'


const dist=await build({configFile:false,logLevel:'error',define:{'process.env.NODE_ENV':'"production"'},build:{
  write:false,lib:{entry:'test/workbook-harness.tsx',formats:['iife'],name:'BookTest'}
}})
const chunks=(Array.isArray(dist)?dist:[dist]).flatMap(r=>r.output)
const browser=await chromium.launch({channel:'chrome'}).catch(()=>chromium.launch())
try {
  const context=await browser.newContext({offline:true,serviceWorkers:'block'})
  const page=await context.newPage()
  const requests=[],errors=[]
  page.on('request',r=>requests.push(r.url()))
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(3000)
  await page.setContent('<!doctype html><html lang="zh"><body><div id="root"></div></body></html>')
  for(const chunk of chunks) {
    if(chunk.type==='chunk')await page.addScriptTag({content:chunk.code})
    else if(chunk.fileName.endsWith('.css'))await page.addStyleTag({content:chunk.source})
  }
  assert.deepEqual(errors,[])
  const dialog=page.getByRole('dialog')
  const select=dialog.getByRole('combobox',{name:'工作表'})
  const apply=dialog.getByRole('button',{name:'导入草稿'})
  const draft=page.locator('textarea')
  async function load(file){
    await page.locator('input').setInputFiles({name:file.name,mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from(await file.arrayBuffer())})
    await dialog.waitFor()
  }
  const records=[['设备','日期','良品率','残值','备注'],['AX-06','2026-12-01','29%','','A,"2"'],['B','2026-12-02','0%','0','只读 <b>']]
  const body=inline([records[0]])+
    '<row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" s="1"><v>44895</v></c><c r="C2" s="2"><v>0.29</v></c><c r="E2" t="inlineStr"><is><t>A,&quot;2&quot;</t></is></c></row>'+
    '<row r="4"><c r="A4" t="s"><v>1</v></c><c r="B4" t="d"><v>2026-12-02</v></c><c r="C4" s="2"><v>0</v></c><c r="D4"><v>0</v></c><c r="E4" t="inlineStr"><is><t>只读 &lt;b&gt;</t></is></c></row>'
  const controls={use1904:true,style:'<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="10"/></cellXfs>',
    strings:'<si><r><t>AX</t></r><r><t>-06</t></r><rPh><t>音</t></rPh></si><si><t>B</t></si><si><t>未使用的信息</t></si>'}
  const small=zip(workbookParts([
    {name:'仅自己',state:'veryHidden',body:'invalid',crc:42},
    {name:'巡检',body},
    {name:'不应可见',state:'hidden',body:'<f>bad</f>',crc:42},
    {name:'备选表',body:inline([['客户','得分'],['示例','32']])},
    {name:'坏表',body:'<row r="1"><c r="A1"><f>SUM(C2)</f><v>9000</v></c></row>'}
  ],controls))
  await load(small)
  await select.waitFor()
  assert.equal(await select.getAttribute('data-value'),'')
  assert.equal(await apply.isDisabled(),true)
  assert.doesNotMatch(await dialog.innerText(),/AX-06|仅自己|不应可见|示例|9000/)
  assert.match(await dialog.innerText(),/2 张隐藏工作表/)
  await nxSelectOption(select,{label:'巡检'})
  await dialog.getByText('AX-06').waitFor()
  assert.equal(await dialog.locator('td b').count(),0)
  assert.match(await dialog.innerText(),/保留 1 个空白单元格/)
  assert.match(await dialog.innerText(),/略过 1 个全空行/)
  await nxSelectOption(select,{label:'坏表'})
  await dialog.getByRole('alert').waitFor()
  assert.match(await dialog.innerText(),/公式/)
  assert.equal(await apply.isDisabled(),true)
  assert.doesNotMatch(await dialog.innerText(),/AX-06|9000/)
  await nxSelectOption(select,{label:'备选表'})
  await dialog.getByText('示例').waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await draft.inputValue(),'')
  await load(small)
  await nxSelectOption(select,{label:'巡检'})
  await apply.click()
  const csv='设备,日期,良品率,残值,备注\nAX-06,2026-12-01,29%,,"A,""2"""\nB,2026-12-02,0%,0,只读 <b>'
  assert.equal(await draft.inputValue(),csv)
  assert.equal(await draft.getAttribute('data-name'),'巡检')
  console.log('✓ Explicit selection, hidden-sheet isolation, sparse cells, rich strings, 1904 dates, percentages, numeric zero, blocked cached formula, cancel and recover')
  const sample=(await readFile('docs/examples/equipment-inspection.csv','utf8')).trim()
  const input=process.argv[2] ? new File([await readFile(process.argv[2])],'普通工作簿.xlsx') : workbook(sample.split('\n').map(s=>s.split(',')))
  await load(input)
  await nxSelectOption(select,{label:'设备巡检'})
  await dialog.getByText(/20 行数据/).waitFor()
  for (const width of [1280,650,390,320]) {
    await page.setViewportSize({width,height:width<700?740:850})
    assert.equal(await dialog.evaluate(el=>[el,el.querySelector('.modal-body'),el.querySelector('.wb-import')].every(n=>n.scrollWidth<=n.clientWidth+1)),true,'dialog overflow '+width)
    assert.equal(await dialog.getByRole('region').evaluate(n=>n.scrollWidth>n.clientWidth),true)
    assert.ok(await apply.evaluate(el=>el.getBoundingClientRect().bottom<=el.closest('dialog').getBoundingClientRect().bottom),'visible apply '+width)
    if(process.env.WORKBOOK_SHOTS){
      await mkdir('.local/research-check',{recursive:true})
      await page.screenshot({path:'.local/research-check/workbook-'+width+'.png',animations:'disabled'})
    }
  }
  await apply.click()
  assert.equal(await draft.inputValue(),sample)
  assert.equal(await draft.getAttribute('data-name'),'设备巡检')
  console.log('✓ 20 lines, 14 columns, 5 equipment groups, literal CSV round-trip, responsive dialog down to 320px')

  // A replacement with the same file name must invalidate a completed preview.
  await load(small)
  await nxSelectOption(select,{label:'备选表'})
  await dialog.getByText('示例').waitFor()
  await load(workbook([['新表','新列'],['X','9']]))
  await select.getByRole('option',{name:'设备巡检'}).waitFor({state:'attached'})
  assert.equal(await select.getAttribute('data-value'),'')
  assert.equal(await apply.isDisabled(),true)
  assert.doesNotMatch(await dialog.innerText(),/示例/)
  await dialog.getByRole('button',{name:'取消'}).click()
  assert.equal(await draft.inputValue(),sample)

  async function parse(file,id='s1') {
    const encoded=Buffer.from(await file.arrayBuffer()).toString('base64')
    return page.evaluate(async ({encoded,id})=>{
      try {
        const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))
        const book=await window.BookTest.openWorkbook(new File([bytes],'站点.xlsx'))
        const selected=await book.readSheet(id)
        return {csv:selected.csv}
      } catch(e){return {error:e.message}}
    },{encoded,id})
  }
  let rejected=0
  async function refusal(file,expected,id) {
    const out=await parse(file,id)
    assert.match(out.error??'',expected,JSON.stringify(out).slice(0,130))
    assert.equal(out.csv,undefined)
    rejected++
  }
  const base=inline([['站点','数据'],['A','1']])
  const head=inline([['站点','数据']])
  const normal={name:'工作表',body:base}
  const pack=(change={},options)=>zip(workbookParts([{...normal,...change}],options))
  const cell=(content,attrs='')=>head+'<row r="2"><c r="A2" t="inlineStr"><is><t>A</t></is></c><c r="B2" '+attrs+'>'+content+'</c></row>'
  await refusal(small,/选择一张可见工作表/,'s4')
  await refusal(pack({state:'hidden'}),/没有可选/)
  for (const attr of ['hidden="1"','ht="0.0"','collapsed="true"']){
    await refusal(pack({body:base.replace('r="2"','r="2" '+attr)}),/隐藏/)
  }
  for (const attr of ['hidden="true"','width="0"','collapsed="1"']){
    await refusal(pack({before:'<cols><col min="2" max="2" '+attr+'/></cols>'}),/隐藏/)
  }
  await refusal(pack({before:'<sheetFormatPr zeroHeight="1"/>'}),/隐藏/)
  await refusal(pack({before:'<sheetViews><sheetView showZeros="false"/></sheetViews>'}),/隐藏零值/)
  await refusal(pack({after:'<hyperlinks><hyperlink ref="A2" r:id="rId3"/></hyperlinks>'}),/链接/)
  await refusal(pack({after:'<mergeCells><mergeCell ref="A1:A2"/></mergeCells>'}),/合并/)
  await refusal(pack({after:'<autoFilter ref="A1:B2"><filterColumn colId="0"/></autoFilter>'}),/筛选/)
  await refusal(pack({body:cell('<f>1+2</f><v>3</v>')}),/B2.*公式/)
  const literal={...normal,body:cell('<v>文字</v>','t="str"')}
  assert.equal((await parse(pack(literal))).csv,'站点,数据\nA,文字')
  await refusal(pack({body:cell('<f>TEXT(1)</f><v>3</v>','t="str"')}),/公式/)
  await refusal(pack({body:cell('<v>3</v>','t="str" vm="2"')}),/映射|错位/)
  await refusal(pack({body:cell('<v>=1+1</v>','t="str"')}),/表达式/)
  for (const path of ['xl/calcChain.xml','xl/metadata.xml','xl/richData/values.xml']) {
    await refusal(zip([...workbookParts([literal]),{path,data:'<unused/>'}]),/公式/)
  }
  assert.equal((await parse(pack({body:cell('<v>2026-12-01T00:00:00.000Z</v>','t="d"')}))).csv,'站点,数据\nA,2026-12-01')
  await refusal(pack({body:cell('<v>2026-12-01T00:05:00.000Z</v>','t="d"')}),/日期/)
  await refusal(pack({body:cell('<v>#N/A</v>','t="e"')}),/错误值/)
  await refusal(pack({body:cell('<v>0</v>','t="s"')}),/共享文本/)
  await refusal(pack({body:cell('<v>1</v>','t="s"')},{strings:'<si><t>unused</t></si>'}),/共享文本/)
  await refusal(pack({body:cell('<v>5</v>','s="1"')},{style:'<cellXfs count="1"><xf/><xf numFmtId="10"/></cellXfs>'}),/索引数量/)
  await refusal(pack({body:cell('<v>5</v>','s="1"')},{style:'<cellStyleXfs><xf numFmtId="10"/></cellStyleXfs><cellXfs><xf/><xf xfId="0" applyNumberFormat="0"/></cellXfs>'}),/B2.*格式/)
  const brokenText=workbookParts([{...normal,body:cell('<v>0</v>','t="s"')}],controls)
    .map(part=>part.path==='xl/sharedStrings.xml'?{...part,data:part.data.replace('<sst ','<sst uniqueCount="100" ')}:part)
  await refusal(zip(brokenText),/B2.*索引数量/)
  await refusal(pack({body:cell('<v>1</v>','s="1"')}),/样式/)
  await refusal(pack({body:cell('<v>https://outside.invalid/</v>')}),/数字无效/)
  await refusal(pack({body:cell('<v>46357.5</v>','s="1"')},controls),/日期/)
  await refusal(pack({body:cell('<v>7</v>','s="1"')},{style:'<numFmts><numFmt numFmtId="164" formatCode=";;;"/></numFmts><cellXfs><xf/><xf numFmtId="164"/></cellXfs>'}),/格式/)
  await refusal(pack({body:base.replace('B2','A2')}),/错位/)
  await refusal(pack({body:base.replace('r="2"','r="1001"')}),/1000/)
  await refusal(pack({body:base.replace('B2','BI2')}),/60 列/)
  await refusal(workbook([['a','b'],...Array.from({length:25},()=>['A','x'.repeat(1500)])]),/30000/)
  await refusal(workbook([['a','b'],['A','=CMD(1)']]),/表达式/)
  await refusal(zip([...workbookParts([normal]),{path:'xl/vbaProject.bin',data:'blocked'}]),/宏/)
  const edited=(path,edit)=>zip(workbookParts([normal]).map(p=>p.path===path?{...p,data:edit(p.data)}:p))
  await refusal(edited('xl/workbook.xml',s=>'<!DOCTYPE workbook [<!ENTITY a SYSTEM "file:///unavailable">]>'+s),/宏|外部/)
  await refusal(edited('xl/workbook.xml',s=>s.replace('rId1','bad')),/映射/)
  await refusal(edited('xl/workbook.xml',s=>s.replace('</sheets>','<sheet name="另一个" r:id="rId1" sheetId="2" state="hidden"/></sheets>')),/映射/)
  await refusal(edited('xl/_rels/workbook.xml.rels',s=>s.replace('worksheets/sheet1.xml','https://outside.invalid/a')),/外部/)
  await refusal(edited('[Content_Types].xml',s=>s.replace('sheet.main','macroEnabled.main')),/宏/)
  const manifest='[Content_Types].xml'
  const defaultWorkbook=s=>s.replace('application/xml','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml')
    .replace(/<Override PartName="\/xl\/workbook.xml"[^>]*\/>/,'')
  assert.equal((await parse(edited(manifest,defaultWorkbook))).csv,'站点,数据\nA,1')
  await refusal(edited(manifest,s=>s.replace('</Types>','<Default Extension="XML" ContentType="application/xml"/></Types>')),/映射/)
  await refusal(edited(manifest,s=>s.replace('</Types>','<Override PartName="/xl/WORKBOOK.xml" ContentType="application/xml"/></Types>')),/映射/)
  await refusal(edited(manifest,s=>defaultWorkbook(s).replace('</Types>','<Override PartName="/xl/workbook.xml" ContentType="application/xml"/></Types>')),/映射/)
  await refusal(edited(manifest,s=>defaultWorkbook(s).replace('sheet.main','macroEnabled.main')),/宏/)
  await refusal(edited('xl/worksheets/sheet1.xml',s=>s.replace('</worksheet>','')),/映射/)
  await refusal(edited('xl/worksheets/sheet1.xml',s=>s.replace('<worksheet','<?xml-stylesheet href="https://outside.invalid/"?><worksheet')),/外部/)
  const external='xl/worksheets/_rels/sheet1.xml.rels'
  const badLink='<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" TargetMode="External" Type="hyperlink" Target="https://outside.invalid/"/></Relationships>'
  await refusal(zip([...workbookParts([normal]),{path:external,data:badLink}]),/外部/)
  assert.equal((await parse(pack({body:cell('<v>  </v>')}))).csv,'站点,数据\nA,')
  assert.equal((await parse(pack({body:cell('<v>0</v>')}))).csv,'站点,数据\nA,0')
  assert.equal((await parse(pack({body:cell('<v>1</v>','t="b"')}))).csv,'站点,数据\nA,TRUE')
  assert.equal((await parse(pack({before:'<cols><col min="2" max="2" style="2"/></cols>',body:cell('<v>0.14</v>')},controls))).csv,'站点,数据\nA,14%')
  console.log('✓ '+rejected+' blocked cases, no silent truncation, no stale draft on file replacement, no network access')
  assert.deepEqual(errors,[])
  assert.deepEqual(requests,[])
} finally {await browser.close()}
