import assert from 'node:assert/strict'
import {basename} from 'node:path'
import pg from 'pg'
import {connection,localRoot} from '../../server/postgres.ts'
import {createApi} from '../../server/api.ts'

assert.ok(process.send&&basename(localRoot).startsWith('nexus-bridge-recovery-'))
const pool=new pg.Pool(await connection())
const app=await createApi(pool,0)
process.send(await app.listen({host:'127.0.0.1',port:Number(process.argv[2])}))
