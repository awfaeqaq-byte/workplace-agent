import {randomBytes,scryptSync,createCipheriv,createDecipheriv} from 'node:crypto'
import {gzipSync,gunzipSync} from 'node:zlib'
import {open,unlink} from 'node:fs/promises'

// The format identifier, salt and nonce are covered by the authentication tag.
// No plaintext, password, database credentials or recovery codes go into temp files.
const magic=Buffer.from('NEXUS-TEAM-01\0','ascii')
const max=128*1024*1024
const overhead=magic.length+32+12+16
function key(password:Buffer,salt:Buffer){
  if(password.length<14||password.length>1024)throw Error('口令需为 14 到 1024 个 UTF-8 字节。')
  return scryptSync(password,salt,32,{N:131072,r:8,p:1,maxmem:256*1024*1024})
}
export function seal(snapshot:unknown,password:Buffer){
  const plain=Buffer.from(JSON.stringify(snapshot))
  if(plain.length>max)throw Error('备份超出本机工具的 128 MiB 单包上限。')
  const salt=randomBytes(32),nonce=randomBytes(12),secret=key(password,salt)
  const header=Buffer.concat([magic,salt,nonce])
  try{
    const body=gzipSync(plain)
    try{
      const cipher=createCipheriv('aes-256-gcm',secret,nonce)
      cipher.setAAD(header)
      const ciphertext=Buffer.concat([cipher.update(body),cipher.final()])
      return Buffer.concat([header,ciphertext,cipher.getAuthTag()])
    }finally{body.fill(0)}
  }finally{plain.fill(0);secret.fill(0)}
}

export function unseal(bytes:Buffer,password:Buffer):unknown{
  if(bytes.length<=overhead||bytes.length>max+1024*1024||!bytes.subarray(0,magic.length).equals(magic))
    throw Error('这不是受支持的团队密封备份。')
  const header=bytes.subarray(0,overhead-16)
  const secret=key(password,header.subarray(magic.length,magic.length+32))
  try{
    const cipher=createDecipheriv('aes-256-gcm',secret,header.subarray(-12))
    cipher.setAAD(header)
    cipher.setAuthTag(bytes.subarray(-16))
    const packed=cipher.update(bytes.subarray(header.length,-16))
    try{
      const final=cipher.final()
      const plain=gunzipSync(final.length?Buffer.concat([packed,final]):packed,{maxOutputLength:max})
      try{return JSON.parse(plain.toString('utf8'))}finally{plain.fill(0)}
    }finally{packed.fill(0)}
  }catch{throw Error('解封失败，请核对口令和备份完整性。')}
  finally{secret.fill(0)}
}

export async function writeSealed(path:string,bytes:Buffer){
  const file=await open(path,'wx',0o600)
  let ok=false
  try{
    await file.writeFile(bytes)
    await file.sync()
    ok=true
  }finally{
    await file.close()
    if(!ok)await unlink(path).catch(()=>{})
  }
}
export async function readSealed(path:string,password:Buffer){
  const file=await open(path,'r')
  try{
    const info=await file.stat()
    if(!info.isFile()||info.size>max+1024*1024)throw Error('密封备份格式或长度无效。')
    return unseal(await file.readFile(),password)
  }finally{await file.close()}
}
