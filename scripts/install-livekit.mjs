// A pinned, project-local SFU. No global install, daemon, user accounts or cloud keys.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { release } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run=promisify(execFile)
export const liveKitVersion='1.14.1'
const filename=process.platform==='win32'?'livekit-server.exe':'livekit-server'
export const localLiveKit=fileURLToPath(new URL('../.local/livekit/'+filename,import.meta.url))

// https://formulae.brew.sh/api/formula/livekit.json and
// https://github.com/livekit/livekit/releases/tag/v1.14.1
const packages={
  arm64_tahoe:'38a7ee14bf3c71628e4f214be87f72a41f96d3a7aec01e7857cab388c24c4399',
  arm64_sequoia:'52b4edad3b8c1aef3a4b7be343de5e86b91ff6ae57e2d18fd7a7bab852f8fab3',
  'linux-x64':'29343c0fec9fd0ef87e68fd339eb7aae4b8c9c22217db7b5695bb0290f91eb54',
  'linux-arm64':'b1c0e69aee187f43b31bf819abd269458a1d592cea10a6b2e7b839739740d21b',
  'win32-x64':'e97e314cde8907ed0a99aebca43f569f9e1ddb0a04e995c37bd04c4acf202734',
  'win32-arm64':'856c0f35332630ea1ab067824a9e35b64c61b065c573bfc51ecdf87fc6960dca'
}
const mac=process.platform==='darwin'
const osMajor=Number(release().split('.')[0])
const platform=mac&&process.arch==='arm64'&&osMajor>=24
  ?(osMajor>=25?'arm64_tahoe':'arm64_sequoia'):process.platform+'-'+process.arch
const checksum=packages[platform]
const curl=['--disable','--fail','--silent','--show-error','--location','--proto','=https','--proto-redir','=https','--connect-timeout','12','--retry','2']
async function download(path){
  if(mac){
    // Public Homebrew bottle, request its anonymous read-only pull ticket.
    const {stdout}=await run('curl',[...curl,'--max-time','30','https://ghcr.io/token?scope=repository:homebrew/core/livekit:pull&service=ghcr.io'])
    const token=JSON.parse(stdout).token
    if(typeof token!=='string'||!token||/[\r\n]/.test(token))throw Error('未取得公开下载许可。')
    await run('curl',[...curl,'--max-time','1200','--header','Authorization: Bearer '+token,
      '--output',path,'https://ghcr.io/v2/homebrew/core/livekit/blobs/sha256:'+checksum])
  }else{
    const os=process.platform==='win32'?'windows':'linux'
    const cpu=process.arch==='x64'?'amd64':'arm64'
    const archive='livekit_'+liveKitVersion+'_'+os+'_'+cpu+(os==='windows'?'.zip':'.tar.gz')
    await run('curl',[...curl,'--max-time','1200','--output',path,'https://github.com/livekit/livekit/releases/download/v'+liveKitVersion+'/'+archive])
  }
}

export async function installLiveKit(archive){
  if(!checksum)throw Error('此系统请自行安装 LiveKit Server，并在启动 Nexus 时设置 NEXUS_LIVEKIT_BIN 绝对路径。')
  await mkdir(dirname(localLiveKit),{recursive:true,mode:0o700})
  const dir=await mkdtemp(join(dirname(localLiveKit),'install-'))
  try{
    const source=archive||join(dir,'archive')
    if(!archive)await download(source)
    if(createHash('sha256').update(await readFile(source)).digest('hex')!==checksum)
      throw Error('下载包 SHA-256 不符，安装已取消。')
    const {stdout}=await run('tar',['-tf',source])
    const member=stdout.split(/\r?\n/).find(line=>line.split('/').at(-1)===filename)
    if(!member)throw Error('发布包内未找到 LiveKit Server。')
    const output=join(dir,filename)
    const binary=await run('tar',['-xOf',source,member],{encoding:'buffer',maxBuffer:150_000_000})
    await writeFile(output,binary.stdout,{mode:0o700})
    await chmod(output,0o700)
    const check=await run(output,['--version'],{timeout:8000})
    if(!check.stdout.includes(liveKitVersion))throw Error('程序版本与发布包不一致。')
    await rename(output,localLiveKit)
  }finally{
    await rm(dir,{recursive:true,force:true})
  }
}

if(import.meta.main){
  try{
    if(process.argv.length>2&&(process.argv.length!==4||process.argv[2]!=='--archive'))throw Error('用法 node scripts/install-livekit.mjs [--archive 本机压缩包]')
    console.log('正在安装 LiveKit Server '+liveKitVersion+'，仅写入项目的 .local/livekit。')
    await installLiveKit(process.argv[3])
    console.log('已校验并安装。可在会议面板邀请管家入会。')
  }catch(error){
    // execFile errors may contain the anonymous pull ticket or local paths.
    console.error(error.cmd?'下载或解包未成功，请检查网络、curl 和 tar。可改用 --archive 指定已下载的同版本发布包。':error.message)
    process.exitCode=1
  }
}
