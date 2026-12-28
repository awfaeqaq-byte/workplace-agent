// Send TERM to this isolated process just as PostgreSQL has started, before
// the first connection can complete. No parent or sibling PID is targeted.
import pg from 'pg'
import {existsSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
const profile=process.env.NEXUS_TEST_STARTUP
if(!profile||profile!==process.env.NEXUS_DATA_DIR||!profile.includes('nx-boot-'))throw Error('Test profile required')
const fn=pg.Client.prototype.connect
pg.Client.prototype.connect=function(...args){
  pg.Client.prototype.connect=fn
  if(!existsSync(join(profile,'pgdata/postmaster.pid')))throw Error('PostgreSQL has not started')
  writeFileSync(join(profile,'sent'),'term',{flag:'wx'})
  process.kill(process.pid,'SIGTERM')
  return fn.apply(this,args)
}
