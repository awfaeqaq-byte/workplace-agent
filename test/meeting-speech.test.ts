import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {createSpeechEngine, speechStatus, transcribeSpeech, closeSpeech} from '../server/meetings/speech.ts'
import {
  speechDirectory, verifyAsset, safePunctuation, speechNative, speechVersion, acousticModel
} from '../server/meetings/speech-assets.ts'

const pcm = (op = 1, bytes = 8000) => {
  const audio = Buffer.alloc(bytes, 100)
  if (audio.length) audio[0] = op
  return audio
}
const isolated = (options = {}) => createSpeechEngine({
  directory: tmpdir(), worker: new URL('./fixtures/meeting-speech-worker.mjs', import.meta.url),
  status: () => ({ready: true, model: 'test', detail: 'test'}), timeoutMs: 1800, ...options
})

test('本机听写 · 只接受 0.25 到 25 秒完整的单声道 PCM16，静音不进入识别', async t => {
  const engine = isolated()
  t.after(engine.close)
  for (const length of [0, 7998, 8001, 800002]) {
    await assert.rejects(engine.transcribe(pcm(1, length)), /PCM/)
  }
  assert.equal(await engine.transcribe(Buffer.alloc(8000)), '')
  assert.equal(await engine.transcribe(Buffer.alloc(800000)), '')
  assert.match(await engine.transcribe(pcm(9, 800000)), /\/9$/)
  assert.equal(typeof speechStatus().detail, 'string')
})

test('本机听写 · 服务端缺少模型时明确拒绝，不能泄漏本机路径', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-speech-'))
  const engine = createSpeechEngine({directory})
  t.after(() => {engine.close(); rmSync(directory, {recursive: true, force: true})})
  assert.equal(engine.status().ready, false)
  assert.ok(!engine.status().detail.includes(directory))
  await assert.rejects(engine.transcribe(pcm()), /meeting-speech.mjs install/)
  const path = join(directory, 'tokens.txt')
  const asset = {bytes: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'}
  writeFileSync(path, 'abc')
  assert.equal(verifyAsset(path, asset), true)
  writeFileSync(path, 'abd')
  assert.equal(verifyAsset(path, asset), false)
  writeFileSync(path, 'more')
  assert.equal(verifyAsset(path, asset), false)
  for (const name of ['sherpa-onnx-node',speechNative]) {
    const root = join(directory,'node_modules',name)
    mkdirSync(root, {recursive:true})
    writeFileSync(join(root,'package.json'), '{"version":"0"}')
    assert.match(engine.status().detail, /版本/)
    writeFileSync(join(root,'package.json'), JSON.stringify({version:speechVersion}))
    writeFileSync(join(root,name === speechNative ? 'sherpa-onnx.node' : 'sherpa-onnx.js'), '')
  }
  assert.match(engine.status().detail, /校验/)
  assert.equal(acousticModel(directory).offline, false)
  mkdirSync(join(directory,'models'))
  writeFileSync(join(directory,'models/accurate.int8.onnx'), 'bad')
  assert.equal(acousticModel(directory).offline, true)
  assert.equal(engine.status().ready, false)
  assert.match(engine.status().detail, /--accurate/)
})

test('本机听写 · 同一进程顺序解码，句子隔离，排队后输入不会被外部修改', async t => {
  const engine = isolated()
  t.after(engine.close)
  const second = pcm(7)
  const requests = Promise.all([engine.transcribe(pcm()), engine.transcribe(second)])
  second.fill(0)
  const [a, b] = await requests
  assert.equal(a.split('/')[0], b.split('/')[0])
  assert.match(b, /\/7$/)
  await engine.close()
  const c = await engine.transcribe(pcm())
  assert.notEqual(a, c)
})

test('本机听写 · 队列上限、排队取消、执行中撤销、关闭，之后可重启', async t => {
  const engine = isolated({capacity: 2})
  t.after(engine.close)
  const signal1 = new AbortController(), signal2 = new AbortController()
  const first = assert.rejects(engine.transcribe(pcm(2), signal1.signal), {name:'AbortError'})
  const next = assert.rejects(engine.transcribe(pcm(7), signal2.signal), {name:'AbortError'})
  await assert.rejects(engine.transcribe(pcm()), /繁忙/)
  signal2.abort()
  await next
  await assert.rejects(engine.transcribe(pcm(), signal2.signal), {name:'AbortError'})
  const third = engine.transcribe(pcm(8))
  signal1.abort()
  await first
  assert.match(await third, /\/8$/)
  const running = assert.rejects(engine.transcribe(pcm(2)), /关闭/)
  const queued = assert.rejects(engine.transcribe(pcm(9)), /关闭/)
  await engine.close()
  await Promise.all([running,queued])
})

test('本机听写 · 安装新模型后不沿用上一份模型进程', async t => {
  let model = 'light'
  const engine = isolated({status: () => ({ready:true, model, detail:''})})
  t.after(engine.close)
  const before = await engine.transcribe(pcm())
  model = 'full'
  assert.notEqual(await engine.transcribe(pcm()), before)
})

test('本机听写 · 超时、退出和错误回包不会泄漏识别内容或串到下一人', async t => {
  const engine = isolated({timeoutMs: 600})
  t.after(engine.close)
  await assert.rejects(engine.transcribe(pcm(2)), /超时/)
  for (const op of [3,4,5]) {
    await assert.rejects(engine.transcribe(pcm(op)), error =>
      error instanceof Error && /本机/.test(error.message) && !/private|wrong/.test(error.message))
    assert.match(await engine.transcribe(pcm()), /\/1$/)
  }
})

test('本机听写 · 空闲自动释放，标点恢复不能篡改人名、数字、空格和原有符号', async t => {
  const engine = isolated({idleMs: 25})
  t.after(engine.close)
  const before = await engine.transcribe(pcm())
  await wait(110)
  assert.notEqual(await engine.transcribe(pcm()), before)
  const raw = '杨明 13点到场请核实'
  assert.equal(safePunctuation(raw, '杨明 13点到场，请核实。'), '杨明 13点到场，请核实。')
  for (const altered of ['阳明 13点到场，请核实。', '杨明 13点到场，请删除。', '杨明 3点到场请核实','杨明13点到场请核实','杨明 13点到场请核实\n']) {
    assert.equal(safePunctuation(raw, altered), raw)
  }
  assert.equal(safePunctuation('A。B', 'AB。'), 'A。B')
  assert.equal(safePunctuation('13万元', '1。3万元。'), '13万元')
  assert.equal(safePunctuation('三点开会', '三，点开会。'), '三点开会')
})

test('本机听写 · 已安装时复核公开普通话样音，未安装时提示离线安装方法', async t => {
  t.after(closeSpeech)
  if (!speechStatus().ready) {
    await assert.rejects(transcribeSpeech(pcm()), /meeting-speech.mjs install/)
    return
  }
  const wav = readFileSync(join(speechDirectory,'models/test_wavs/0.wav'))
  const data = wav.indexOf('data')
  assert.ok(data > 0)
  const text = await transcribeSpeech(wav.subarray(data + 8, data + 8 + wav.readUInt32LE(data + 4)))
  assert.match(text, /大家如果对我的研究感兴趣/)
  assert.equal(await transcribeSpeech(Buffer.alloc(32000)), '')
})
