import {execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {lstat,readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {promisify} from 'node:util'
import {z} from 'zod'
import {fail} from '../store.ts'
import {label} from './work.ts'

export const peerInvite=z.strictObject({op:z.literal('invite'),as:label,member:label,confirmed:z.literal(true)})
export const inviteCode=z.string().regex(/^[A-Za-z0-9_-]{32}$/)
type Device={origin:string;name?:string;actor:string;tenant:string;token:string}
const config=z.strictObject({origin:z.string().startsWith('https://'),member:label,host:z.ipv4(),
  deviceHash:z.string().regex(/^[a-f0-9]{64}$/)})
export function deviceHash(b:Device){
  return createHash('sha256').update(JSON.stringify([b.tenant,b.actor,b.token])).digest('hex')
}

// This is a local operator setting. Neither the relay nor an incoming invitation
// can promote a device, choose the SSH destination or supply shell arguments.
async function destination(root:string,b:Device){
  try{
    const path=join(root,'peer-admin.json')
    const info=await lstat(path)
    if(!info.isFile()||info.nlink!==1||info.size>2048||info.uid!==process.getuid?.()||info.mode&0o077)return
    const c=config.parse(JSON.parse(await readFile(path,'utf8')))
    if(c.origin===b.origin&&c.member===b.name&&c.deviceHash===deviceHash(b))return c.host
  }catch{/* Absent or invalid local operator settings never grant access. */}
}

const exec=promisify(execFile)
async function ssh(args:string[],signal:AbortSignal){
  const {stdout}=await exec('/usr/bin/ssh',args,{shell:false,timeout:10_000,signal,maxBuffer:4096,
    env:{HOME:process.env.HOME,PATH:'/usr/bin:/bin',LANG:'C'}})
  return stdout
}

export function peerAdmin(root:string,run=ssh){
  return {
    allowed:async(b:Device)=>!!await destination(root,b),
    issue:async(b:Device,member:string,signal:AbortSignal)=>{
      const host=await destination(root,b)
      if(!host)fail(403,'仅已授权的本机管理员可以邀请队友。')
      label.parse(member)
      const expires=Date.now()+15*60_000
      let output:string
      try{
        output=await run(['-T','-F','/dev/null','-o','BatchMode=yes','-o','ConnectTimeout=7',
          '-o','StrictHostKeyChecking=yes','-o','UpdateHostKeys=no','-o','ForwardAgent=no',
          '-o','ClearAllForwardings=yes','ubuntu@'+host,
          'sudo -n -u nexus-peer env NEXUS_HUB_DIR=/var/lib/nexus-peer /usr/local/bin/node /opt/nexus-peer/hub-cli.ts invite '+member],signal)
      }catch(e){
        // Never serialize subprocess errors, arguments or buffers into API responses.
        if(String((e as {stderr?:string})?.stderr).includes('名称已使用'))
          fail(409,'代号已占用或有尚未到期的邀请。请核对代号或等待原邀请到期。')
        fail(422,'未能确认邀请结果。请检查本机管理连接。若已签发，原邀请将在 15 分钟后失效。')
      }
      const code=inviteCode.safeParse(output.trim())
      if(!code.success)fail(422,'未收到有效邀请码，请核对中继配置。')
      return {member,origin:b.origin,expires,code:code.data}
    }
  }
}
