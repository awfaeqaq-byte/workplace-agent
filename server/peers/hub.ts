// Single-group mailbox. Run behind an HTTPS reverse proxy on the same host.
// No model, tool access, shared Nexus database, or remote administration.
import {createHash,randomBytes} from 'node:crypto'
import {closeSync,lstatSync,mkdirSync,openSync} from 'node:fs'
import {createServer,type IncomingMessage} from 'node:http'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'

const minute=60_000,day=1440*minute
const namePattern=/^[a-z][a-z0-9_-]{1,31}$/
const tokenPattern=/^[a-f0-9]{64}$/
const idPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const digest=(value:string)=>createHash('sha256').update(value).digest('hex')
class Refusal extends Error {
  status:number
  constructor(status:number,message:string){super(message);this.status=status}
}
function check(ok:unknown,status=400,message='请检查请求参数。'):asserts ok {
  if(!ok)throw new Refusal(status,message)
}
const unknown='工单或成员不存在，或工单已到期。'
const denied='凭据无效或已失效。'
const conflict='工单已撤回，或同一编号的内容不一致。'
const fields={join:['code','token'],sync:[],ask:['id','to','question'],reply:['id','answer'],cancel:['id']}
type Op=keyof typeof fields
type Body=Record<string,string>
function text(value:string,max:number){
  return value.length<=max&&value.trim()&&value.isWellFormed()&&!value.includes('\0')
}

async function input(req:IncomingMessage,op:Op):Promise<Body>{
  check(/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']??''),415,'只接收 JSON。')
  const chunks:Buffer[]=[]
  let size=0
  for await(const chunk of req.iterator({destroyOnReturn:false})){
    size+=chunk.length
    check(size<=8192,413,'请求太长。')
    chunks.push(chunk)
  }
  let body:Body
  try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))}
  catch{throw new Refusal(400,'无法读取 JSON。')}
  const keys=fields[op]
  check(body&&typeof body==='object'&&!Array.isArray(body)&&Object.keys(body).length===keys.length&&
    keys.every(k=>Object.hasOwn(body,k)&&typeof body[k]==='string'))
  return body
}

function storage(dir:string){
  mkdirSync(dir,{recursive:true,mode:0o700})
  const path=join(dir,'hub.sqlite')
  const folder=lstatSync(dir)
  check(folder.isDirectory()&&(process.platform==='win32'||!(folder.mode&0o077)&&folder.uid===process.getuid?.()),
    400,'请使用当前用户专属的数据目录，权限为 700。')
  try{closeSync(openSync(path,'wx',0o600))}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}
  const file=lstatSync(path)
  check(file.isFile()&&file.nlink===1&&(process.platform==='win32'||!(file.mode&0o077)&&file.uid===process.getuid?.()),
    400,'请检查中继数据库的类型、归属和权限。')
  const db=new DatabaseSync(path,{timeout:2500})
  try{
    db.exec(`
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS members(
        name TEXT PRIMARY KEY,code TEXT UNIQUE,until_ms INTEGER NOT NULL,token TEXT UNIQUE
      ) STRICT;
      CREATE TABLE IF NOT EXISTS tickets(
        id TEXT PRIMARY KEY,sender TEXT NOT NULL REFERENCES members(name),
        recipient TEXT NOT NULL REFERENCES members(name),question TEXT NOT NULL,
        answer TEXT,created INTEGER NOT NULL,expires INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS by_expiry ON tickets(expires);
      CREATE INDEX IF NOT EXISTS by_sender ON tickets(sender);
      CREATE INDEX IF NOT EXISTS by_recipient ON tickets(recipient);
    `)
  }catch(e){db.close();throw e}
  return db
}

export function openHub(dir:string){
  const db=storage(dir)
  // All account changes and message decisions are serialized with the CLI.
  // Read request bodies before the lock and never await inside the transaction.
  function atomic<T>(fn:(now:number)=>T):T{
    db.exec('BEGIN IMMEDIATE')
    try{
      const value=fn(Date.now())
      db.exec('COMMIT')
      return value
    }catch(e){db.exec('ROLLBACK');throw e}
  }
  function cleanup(now:number){
    db.prepare('DELETE FROM tickets WHERE expires<=?').run(now)
    db.prepare('DELETE FROM members WHERE token IS NULL AND code IS NOT NULL AND until_ms<=?').run(now)
  }
  const timer=setInterval(()=>{
    try{atomic(cleanup)}catch{console.warn('中继到期数据暂未清理，稍后重试。')}
  },minute).unref()

  function invite(name:string){
    check(namePattern.test(name),400,'名称须以小写英文字母开头，可含数字、下划线和短横线，共 2 至 32 位。')
    return atomic(now=>{
      cleanup(now)
      check(!db.prepare('SELECT 1 FROM members WHERE name=?').get(name),409,'名称已使用，请换用新的名称。')
      const code=randomBytes(24).toString('base64url')
      db.prepare('INSERT INTO members(name,code,until_ms) VALUES(?,?,?)').run(name,digest(code),now+15*minute)
      return code
    })
  }
  function revoke(name:string){
    check(namePattern.test(name))
    atomic(()=>{
      // A retired address can never silently route old questions to a new device.
      const result=db.prepare('UPDATE members SET token=NULL,code=NULL WHERE name=? AND code IS NOT NULL').run(name)
      check(result.changes,404,'没有该成员或邀请。')
      db.prepare('DELETE FROM tickets WHERE sender=? OR recipient=?').run(name,name)
    })
  }

  let windowStart=0
  const counts=new Map<string,number>()
  function limit(key:string,max:number,now:number){
    if(now-windowStart>=minute||now<windowStart){counts.clear();windowStart=now}
    const count=(counts.get(key)??0)+1
    counts.set(key,count)
    check(count<=max,429,'请求频繁，请稍后重试。')
  }
  function handle(op:Op,authorization:string,b:Body,now:number){
    if(op==='join'){
      limit(':join',30,now)
      check(/^[A-Za-z0-9_-]{32}$/.test(b.code)&&tokenPattern.test(b.token))
      const hash=digest(b.token)
      const member=db.prepare('SELECT name,until_ms,token FROM members WHERE code=?').get(digest(b.code))
      check(member,401,denied)
      if(member.token===null){
        check(Number(member.until_ms)>now,401,denied)
        check(!db.prepare('SELECT 1 FROM members WHERE token=?').get(hash),409,'请为此设备重新生成独立凭据。')
        db.prepare('UPDATE members SET token=? WHERE name=?').run(hash,member.name)
      }else check(member.token===hash,401,denied)
      return {name:member.name}
    }
    const token=/^Bearer ([a-f0-9]{64})$/.exec(authorization)?.[1]
    const name=token&&db.prepare('SELECT name FROM members WHERE token=?').get(digest(token))?.name
    if(!name){limit(':denied',120,now);throw new Refusal(401,denied)}
    limit(String(name),180,now)
    if(op==='sync'){
      const peers=db.prepare('SELECT name FROM members WHERE token IS NOT NULL AND name<>? ORDER BY name').all(name).map(r=>r.name)
      // Requests in a single millisecond still have a definite commit order.
      // Client-chosen UUIDs cannot move a later ticket ahead of an earlier one.
      const rows=db.prepare(`SELECT id,sender AS "from",recipient AS "to",question,answer,created,expires
        FROM tickets WHERE (sender=? OR recipient=?) AND expires>? ORDER BY created,rowid`).all(name,name,now)
      const tickets=rows.map(({answer,...rest})=>answer===null?
        {...rest,status:rest.question?'pending':'cancelled'}:{...rest,answer,status:'answered'})
      return {name,peers,tickets,now}
    }
    check(idPattern.test(b.id))
    const existing=db.prepare('SELECT * FROM tickets WHERE id=? AND expires>?').get(b.id,now)
    if(op==='ask'){
      check(namePattern.test(b.to)&&b.to!==name&&text(b.question,300))
      check(db.prepare('SELECT 1 FROM members WHERE name=? AND token IS NOT NULL').get(b.to),404,unknown)
      if(existing)check(existing.sender===name&&existing.recipient===b.to&&existing.question===b.question,409,conflict)
      else{
        // Bound the unpaged mailbox and reject new work rather than silently truncating.
        for(const peer of [name,b.to]){
          const row=db.prepare('SELECT count(*) AS n FROM tickets WHERE (sender=? OR recipient=?) AND expires>?').get(peer,peer,now)
          check(Number(row?.n)<200,429,'收件箱已满，请等待旧工单过期。')
        }
        const added=db.prepare('INSERT OR IGNORE INTO tickets(id,sender,recipient,question,created,expires) VALUES(?,?,?,?,?,?)')
          .run(b.id,name,b.to,b.question,now,now+day)
        check(added.changes,409,conflict)
      }
    }else if(op==='reply'){
      check(text(b.answer,600))
      check(existing&&existing.recipient===name,404,unknown)
      check(existing.question&&(existing.answer===null||existing.answer===b.answer),409,conflict)
      if(existing.answer===null)db.prepare('UPDATE tickets SET answer=? WHERE id=?').run(b.answer,b.id)
    }else{
      check(existing&&existing.sender===name,404,unknown)
      db.prepare("UPDATE tickets SET question='',answer=NULL WHERE id=?").run(b.id)
    }
    return {ok:true}
  }

  const server=createServer({requestTimeout:10000,headersTimeout:8000,maxHeaderSize:8192},async(req,res)=>{
    res.setHeader('Content-Type','application/json; charset=utf-8')
    res.setHeader('Cache-Control','no-store')
    try{
      const op=req.url?.match(/^\/v1\/peers\/(join|sync|ask|reply|cancel)$/)?.[1] as Op|undefined
      check(req.method==='POST'&&op,404,'未知接口。')
      const body=await input(req,op)
      const result=atomic(now=>handle(op,req.headers.authorization??'',body,now))
      res.end(JSON.stringify(result))
    }catch(e){
      const reason=e instanceof Refusal?e:new Refusal(503,'中继暂时无法处理该请求。')
      res.statusCode=reason.status
      if(!req.complete){res.setHeader('Connection','close');req.resume()}
      if(reason.status===429)res.setHeader('Retry-After','60')
      res.end(JSON.stringify({error:reason.message}))
    }
  })
  server.maxConnections=128
  async function close(){
    clearInterval(timer)
    if(server.listening)await new Promise<void>(done=>server.close(()=>done()))
    if(db.isOpen)db.close()
  }
  return {server,invite,revoke,close}
}
