// Test-only synthetic child. Never opens an app, Core Audio, or a microphone.
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {speechAssets,speechDirectory,verifyAsset} from '../server/meetings/speech-assets.ts'
const mode = process.argv[2]
if (mode === 'denied') {
  process.stderr.write('denied\n')
  process.exit(1)
}
if (mode === 'idle') {
  process.stdin.resume()
} else {
  let speech = Buffer.alloc(32000)
  if(mode==='sample'||mode==='sample-tencent'){
    const path=join(speechDirectory,'models/test_wavs/0.wav')
    if(!verifyAsset(path,speechAssets['test_wavs/0.wav']))process.exit(1)
    const wav=readFileSync(path)
    const offset=wav.indexOf('data')+8
    speech=wav.subarray(offset,offset+wav.readUInt32LE(offset-4))
  }else for (let i = 0; i < speech.length; i+=2) speech.writeInt16LE(Math.round(5000*Math.sin(i/14)), i)
  if(mode==='slow-tail')await wait(210)
  process.stderr.write('approved\n')
  await new Promise(resolve=>process.stdin.on('data',chunk=>{if(String(chunk).includes('begin'))resolve()}))
  process.stderr.write('listening\n')
  if(mode==='ax-denied')process.stderr.write('speaker-unavailable\n')
  if(mode==='tencent'||mode==='hints-off'||mode==='sample-tencent'){
    const mark=(ms,name)=>'speaker:'+ms+':'+Buffer.from(name).toString('base64')+'\n'
    const n=Math.ceil(speech.length/8000)
    const events=Array.from({length:n},(_,i)=>mark(i*250,'林岚')).join('')+mark(n*250,'张明')
    process.stderr.write(events.slice(0,12))
    process.stderr.write(events.slice(12))
  }
  await wait(15)
  process.stdout.write(speech.subarray(0,123))
  process.stdout.write(speech.subarray(123))
  if (mode !== 'tail' && mode !== 'slow-tail') process.stdout.write(Buffer.alloc(32000))
  process.stdin.on('data', chunk => {
    if (String(chunk).includes('finish')) process.exit(0)
  })
}
