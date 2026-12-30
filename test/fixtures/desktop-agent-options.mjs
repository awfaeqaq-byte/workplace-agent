import assert from 'node:assert/strict'
import {appendFileSync,readFileSync} from 'node:fs'
import {basename,dirname,join} from 'node:path'
import jpeg from 'jpeg-js'

if(!process.argv[1].endsWith('fixture.cjs')){
  // Reuse the offline page with two identically named links, an input
  // that must be masked and a colour swap on each visit to the catalogue.
  await import('./desktop-pages.mjs')
}else{
  if(process.argv[2]==='login')process.exit(0)
  const folder=dirname(process.argv[1])
  assert.match(basename(folder),/^research-db-[a-zA-Z0-9]+$/)
  assert.equal(basename(dirname(folder)),'.local')
  const record=action=>appendFileSync(join(folder,'desktop-options-events'),action+'\n')
  const prompt=readFileSync(0,'utf8')
  assert.ok(process.argv.includes('read-only'))
  assert.doesNotMatch(prompt,/INPUT_ONLY|HIDDEN_TEXT|data:image|frame\.jpg|\/variant\//)
  const messages=JSON.parse(prompt.split('\n').at(-1))
  const input=messages.at(-1).content
  const images=process.argv.filter((_,i)=>process.argv[i-1]==='--image')
  let text
  if(process.argv.includes('--output-schema')){
    const {goal,context,page,history}=JSON.parse(input)
    const combined=goal==='打开 https://course.example.org/ 并点开蓝色那门课程'
    const vision=goal==='点开蓝色那门课程'||combined
    // Permission alone is not a request for pixels. Only the decision
    // immediately after the screenshot action may carry an attachment.
    const hasFrame=history?.at(-1)?.call.action==='screenshot'&&!!context.image
    if(!page)assert.notEqual(!!context.image,!!context.promptImage)
    if(goal==='核对一下当前网页的数据\n只读当前页')assert.equal(!!context.image,false)
    assert.equal(images.length,hasFrame?1:0)
    let action,target=''
    if(goal==='打开 https://course.example.org/'){
      if(!page){
        action='open'
        target='https://course.example.org/'
      }else{
        assert.equal(page.title,'课程目录')
        action='finish'
        target='已打开课程目录。'
      }
    }else if(vision){
      assert.equal(context.host,'course.example.org')
      if(combined&&!page){
        action='open'
        target='https://course.example.org/'
      }else if(!page||combined&&history.at(-1).call.action==='open')action='screenshot'
      else if(!context.image){
        assert.equal(!!context.promptImage,false)
        assert.equal(history.at(-1).call.action,'screenshot')
        action='finish'
        target='无法根据文字判断链接的颜色。'
      }else if(hasFrame){
        assert.deepEqual(page.links.map(l=>l.label),['查看课程','查看课程'])
        const {width,height,data}=jpeg.decode(readFileSync(images[0]))
        assert.deepEqual([width,height],[1200,760])
        const rgb=(x,y)=>data.subarray((y*width+x)*4,(y*width+x)*4+3)
        assert.ok(rgb(200,510).every(c=>c>245),'输入框未被遮住')
        const blue=[180,690].map(x=>rgb(x,320)).map(([r,,b])=>b>205&&r<80)
        assert.equal(blue.filter(Boolean).length,1)
        record(blue[0]?'blue left':'blue right')
        action='click'
        target=page.links[blue.indexOf(true)].ref
      }else{
        assert.equal(history.at(-1).call.action,'click')
        assert.match(page.text,/课程共有七节课/)
        action='finish'
        target='蓝色课程共有七节课。'
      }
    }else if(goal==='先读当前目录，再每天跟进课程报价'||goal==='读完当前目录后，帮我分析课时'){
      if(!page)action='read'
      else{
        assert.equal(page.title,'课程目录')
        assert.equal(history.at(-1).call.action,'read')
        action=goal.includes('跟进')?'watch':'studio'
      }
    }else if(goal==='我想看另一个，你知道指哪个吗'){
      action='ask'
      target='请告诉我另一门课程的名称。'
    }else if(goal==='每天帮我盯这个页面'){
      action='watch'
      target='current'
    }else if(goal==='每天跟进课程报价')action='watch'
    else if(goal==='核对一下当前网页的数据\n只读当前页'){
      action=page?'finish':'read'
      if(page){
        assert.match(page.text,/七节课/)
        target='页面记录七节课。'
      }
    }else if(goal==='请展示工作成果所在的文件夹')action='files'
    else if(['准备一条统计工作目录文件数量的命令','统计测试文件行数','计算测试文件合计','尝试修改测试文件'].includes(goal))action='terminal'
    else assert.fail('Unexpected tool request')
    record(action)
    text=JSON.stringify({action,target})
  }else{
    assert.equal(images.length,0)
    if(input==='统计测试文件行数')text=JSON.stringify({action:'stats',summary:'按行核查。',value:'统计.csv'})
    else if(input==='计算测试文件合计')text=JSON.stringify({action:'calculate',summary:'只读计算合计。',value:'awk \'{s+=$1} END{print s}\' 统计.csv'})
    else if(input==='尝试修改测试文件')text=JSON.stringify({action:'calculate',summary:'模拟错误分类。',value:'echo 9 > 统计.csv'})
    else if(prompt.includes('JSON Schema')){
      assert.equal(input,'准备一条统计工作目录文件数量的命令')
      record('plan')
      text=JSON.stringify({action:'run',summary:'统计工作目录中的文件数量。',value:'find . -type f | wc -l'})
    }else{
      assert.match(input,/打开 https:\/\/course\.example\.org\//)
      record('chat')
      text='本轮仅作文字回答。'
    }
  }
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
  console.log(JSON.stringify({type:'turn.completed'}))
}
