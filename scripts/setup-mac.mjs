#!/usr/bin/env node
// Explicit install only. Chat startup never downloads model components.
import {execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {createReadStream, existsSync} from 'node:fs'
import {link,mkdir,mkdtemp,rename,rm} from 'node:fs/promises'
import {basename,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {macAssets} from '../server/chat/engine-process.ts'

const run=promisify(execFile)
const dir=fileURLToPath(new URL('../.local/llm/',import.meta.url))
const archive='llama-arm.tgz'
const archiveHash='3e2bdafa404724c798f578f72f1e11b17d4316207761ef133e0166fddd99c01b'
const archiveURL='https://api.github.com/repos/ggml-org/llama.cpp/releases/assets/938486812'
const modelName=macAssets.model+'.gguf'
const modelURL='https://modelscope.cn/models/Qwen/Qwen3-0.6B-GGUF/resolve/master/'+modelName

async function verify(file,expected){
  const hash=createHash('sha256')
  for await(const chunk of createReadStream(file,{highWaterMark:8*1024*1024}))hash.update(chunk)
  if(hash.digest('hex')!==expected)throw Error(basename(file)+' 校验失败，未启用。请检查已有文件或下载来源。')
}
async function verifyRuntime(path){
  for(const [name,digest] of Object.entries(macAssets.binaries))await verify(join(path,name),digest)
}
async function asset(stage,name,url,digest){
  const target=join(dir,name)
  if(existsSync(target)){
    await verify(target,digest)
    return target
  }
  console.log('正在下载 '+name+' …')
  const file=join(stage,name)
  await run('/usr/bin/curl',['--disable','--fail','--silent','--show-error','--location','--retry','2',
    '--proto','=https','--proto-redir','=https','--connect-timeout','20','--max-time','1800',
    '--header','Accept: application/octet-stream','--output',file,url])
  await verify(file,digest)
  // Publish only a complete verified file, without replacing a concurrent install.
  await link(file,target)
  return target
}

async function install(){
  if(process.platform!=='darwin'||process.arch!=='arm64')throw Error('此脚本只支持 Apple 芯片 Mac，请使用原生 arm64 Node。')
  await mkdir(dir,{recursive:true,mode:0o700})
  const stage=await mkdtemp(join(dir,'.setup-'))
  try{
    const runtime=join(dir,macAssets.runtime)
    if(existsSync(runtime))await verifyRuntime(runtime)
    else{
      const tar=await asset(stage,archive,archiveURL,archiveHash)
      await run('/usr/bin/tar',['-xzf',tar,'-C',stage])
      const unpacked=join(stage,macAssets.runtime)
      await verifyRuntime(unpacked)
      await rename(unpacked,runtime)
    }
    console.log('llama.cpp b13709 已校验。')
    await asset(stage,modelName,modelURL,macAssets.weights)
    console.log(macAssets.model+' 已校验。启动工作台后，首次使用时会加载本机模型。')
  }finally{
    await rm(stage,{recursive:true,force:true})
  }
}
install().catch(error=>{
  console.error('安装未完成。'+(error.message||'请检查网络或目录权限。'))
  process.exitCode=1
})
