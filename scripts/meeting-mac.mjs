#!/usr/bin/env node
// No package downloads. Installation and verification never start an audio tap.
import {execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {copyFile,lstat,mkdir,mkdtemp,readFile,rename,rm,writeFile} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {promisify} from 'node:util'

const run=promisify(execFile)
const root=dirname(import.meta.dirname)
const source=join(root,'native/meeting-audio')
const local=join(root,'.local/meeting-mac')
const name='NexusMeetingAudio.app'
const installed=join(local,'current')
const exe=join(name,'Contents/MacOS/NexusMeetingAudio')
export const macHelper=join(installed,exe)
const flags={timeout:10000,maxBuffer:40000}
const digest=async (...files)=>{
  const hash=createHash('sha256')
  for(const file of files)hash.update(await readFile(file))
  return hash.digest('hex')
}
async function support(){
  if(process.platform!=='darwin'||!['arm64','x64'].includes(process.arch))throw Error('仅支持安装了 Node.js 的 Mac。')
  const {stdout}=await run('/usr/bin/sw_vers',['-productVersion'],flags)
  const [major,minor]=stdout.trim().split('.').map(Number)
  if(!(major>14||major===14&&minor>=2))throw Error('需要 macOS 14.2 或更新版本。')
}
const swiftSources=['main.swift','TencentSpeaker.swift'].map(file=>join(source,file))
const sourceHash=()=>digest(...swiftSources,join(source,'Info.plist'))
export async function verifyMacBuild(dir=installed){
  await support()
  for(const path of [local,dir,join(dir,name),join(dir,exe),join(dir,'receipt.json')]){
    const st=await lstat(path)
    if(st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o022)!==0)throw Error('组件必须由本人持有，且不可由其他用户修改。')
  }
  const saved=JSON.parse(await readFile(join(dir,'receipt.json'),'utf8'))
  if(saved.source!==await sourceHash()||saved.binary!==await digest(join(dir,exe)))throw Error('组件已改变，请重新安装。')
  await run('/usr/bin/codesign',['--verify','--deep','--strict',join(dir,name)],flags)
}
async function check(dir=installed){
  await verifyMacBuild(dir)
  const {stdout}=await run(join(dir,exe),['--self-test'],{...flags,env:{}})
  if(stdout.trim()!=='ok 16000 mono pcm16')throw Error('合成音频格式自检失败。')
}
async function install(){
  await support()
  // Reuse an unchanged local signature so a repeat setup does not replace an approved app.
  if(await check().then(()=>true,()=>false))return
  await mkdir(local,{recursive:true,mode:0o700})
  const stage=await mkdtemp(join(local,'.stage-'))
  try{
    const target=join(stage,exe)
    await mkdir(dirname(target),{recursive:true,mode:0o755})
    await copyFile(join(source,'Info.plist'),join(stage,name,'Contents/Info.plist'))
    const arch=process.arch==='arm64'?'arm64':'x86_64'
    const modules=join(stage,'swift-cache')
    await run('/usr/bin/xcrun',['swiftc','-swift-version','5','-target',arch+'-apple-macosx14.2','-O',
      '-module-cache-path',modules,...swiftSources,'-o',target],{timeout:180000})
    await rm(modules,{recursive:true,force:true})
    await run('/usr/bin/codesign',['--sign','-','--force','--options','runtime','--timestamp=none',join(stage,name)],flags)
    await writeFile(join(stage,'receipt.json'),JSON.stringify({binary:await digest(target),source:await sourceHash()}),{mode:0o600})
    await check(stage)
    const previous=join(local,'.previous-'+Date.now())
    const old=await lstat(installed).catch(()=>null)
    if(old){
      if(!old.isDirectory()||!await lstat(join(installed,'receipt.json')).catch(()=>null))throw Error('安装位置已有其他内容，请先备份。')
      await rename(installed,previous)
    }
    try{await rename(stage,installed)}
    catch(e){if(old)await rename(previous,installed);throw e}
    if(old)await rm(previous,{recursive:true,force:true})
  }finally{await rm(stage,{recursive:true,force:true})}
}
if(import.meta.main){
  try{
    const op=process.argv[2]??'check'
    if(op==='install')await install()
    else if(op==='check')await check()
    else throw Error('请使用 node scripts/meeting-mac.mjs install 或 check。')
    console.log('Mac 听会组件已签名，合成 PCM 自检通过。未打开系统音频，也未请求权限。')
  }catch(e){
    const reason=e.code==='ENOENT'?'缺少组件或 Apple 命令行工具，请运行 node scripts/meeting-mac.mjs install。':e.stderr||e.message
    console.error('Mac 听会组件未就绪。'+reason)
    process.exitCode=1
  }
}
