// This command is strictly offline. It never reads an API token or sends data.
import {writeFile} from 'node:fs/promises'
import {checkVexaCheckout,readLocalData,reviewVexaExports} from '../server/meetings/vexa-offline.ts'

const [action,...args]=process.argv.slice(2)
try{
  if(action==='verify'&&args.length===1){
    console.log(JSON.stringify(await checkVexaCheckout(args[0]),null,2))
  }else if(action==='review'&&args.length===5&&args[0]==='--authorized'&&args[4].endsWith('.txt')){
    const [receipt,meeting,transcript]=await Promise.all(args.slice(1,4).map(async file=>JSON.parse((await readLocalData(file)).toString())))
    const text=reviewVexaExports(receipt,meeting,transcript)
    await writeFile(args[4],text+'\n',{flag:'wx',mode:0o600})
    console.log('已生成本机待核对文本。请核对发言人和原话后，再在「会议原文」中导入。')
  }else{
    console.error('用法\n  node scripts/vexa-check.mjs verify <v0.12.28 源码目录>\n  node scripts/vexa-check.mjs review --authorized <创建回执.json> <已结束会议.json> <按编号导出的转写.json> <待核对.txt>')
    process.exitCode=2
  }
}catch{
  console.error(action==='verify'?'未能核实已审阅版本的关键文件，保持禁用在线入会。':
    '请检查文件权限、会议归属、单次连接、时间、定稿状态及受限文本。输出文件必须尚不存在。')
  process.exitCode=1
}
