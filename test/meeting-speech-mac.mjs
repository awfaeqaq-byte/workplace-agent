// Optional, reproducible Chinese meeting benchmark. No microphone or network access.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync} from 'node:fs'
import {join} from 'node:path'
import {createSpeechEngine, speechStatus} from '../server/meetings/speech.ts'
import {speechDirectory} from '../server/meetings/speech-assets.ts'

const phrases = [
  '今天我们决定周五前提交测试报告。',
  '张三负责核对本周订单数量，王芳负责联系供应商。',
  '我们周五下午三点前核对合同，李明负责联系对方。',
  '如果采购单没有签字，这批货就不能发出。',
  '今天先不发邮件，等到客户确认之后再讨论。',
  '请问下周可以上线吗？暂时还不行。',
  '预计本月成本下降百分之十五，初步报价为三万五千元。',
  '会议改到下周二下午两点，刚才说的周一取消。',
  '销售部门需要核实本季度的交付成本。',
  '法务认为合同第二条和第六条存在冲突。',
  '供应商可能在九月二十日恢复正常配送。',
  '请把五十六台设备改成六十五台。',
  '上周产线故障三次，累计停工两小时。',
  '这个项目的预算还没有批准，请不要自动安排采购。',
  '会议记录由刘洋整理，明早九点前发给负责人。',
  '现在没有足够的证据证明需求量上升。'
]

function distance(a, b) {
  let row = Array.from({length:b.length+1}, (_, i) => i)
  for (let i = 0; i < a.length; i++) {
    const next = [i + 1]
    for (let j = 0; j < b.length; j++) {
      next.push(Math.min(next[j]+1, row[j+1]+1, row[j] + Number(a[i] !== b[j])))
    }
    row = next
  }
  return row.at(-1)
}
const clean = s => s.replace(/[，。！？、：； ]/gu, '')

if (process.platform !== 'darwin') throw Error('此回放使用 macOS 的 say 和 afconvert，请在 Mac 上运行。')
const status = speechStatus()
if (!status.ready) throw Error(status.detail)
const voiceList = execFileSync('/usr/bin/say', ['-v','?'], {encoding:'utf8'}).split('\n')
const voices = voiceList.filter(line => /^(Eddy|Tingting)\b.*\szh_CN\s/.test(line))
  .map(line => line.split('zh_CN')[0].trim())
if (!voices.length) throw Error('当前未找到可用的本机中文 Tingting 或 Eddy 语音。')
const scratch = mkdtempSync(join(speechDirectory,'.benchmark-'))
const profiles = []
try {
  for (const name of ['model.int8.onnx', 'accurate.int8.onnx']) {
    if (!existsSync(join(speechDirectory,'models',name))) continue
    const directory = join(scratch,name)
    mkdirSync(join(directory,'models'), {recursive:true})
    symlinkSync(join(speechDirectory,'node_modules'), join(directory,'node_modules'), 'dir')
    for (const file of [name,'tokens.txt','punct.int8.onnx']) {
      const path = join(speechDirectory,'models',file)
      if (existsSync(path)) linkSync(path, join(directory,'models',file))
    }
    profiles.push({engine:createSpeechEngine({directory}), errors:0, exact:0, ms:0})
  }

  let seconds = 0, chars = 0
  for (const voice of voices) {
    for (const [i, text] of phrases.entries()) {
      const a = join(scratch, 'sample.aiff'), w = join(scratch, 'sample.wav')
      execFileSync('/usr/bin/say', ['-v',voice,'-r',String(170 + (i%3) * 10),'-o',a,text])
      execFileSync('/usr/bin/afconvert', ['-f','WAVE','-d','LEI16@16000','-c','1',a,w])
      const wav = readFileSync(w), idx = wav.indexOf('data') + 8
      assert.ok(idx > 8)
      const pcm = wav.subarray(idx, idx + wav.readUInt32LE(idx-4))
      seconds += pcm.length / 32000
      const expected = clean(text)
      chars += expected.length
      for (const p of profiles) {
        const t0 = performance.now()
        const result = await p.engine.transcribe(pcm)
        p.ms += performance.now() - t0
        const edits = distance(expected, clean(result))
        p.exact += Number(edits === 0)
        p.errors += edits
      }
    }
  }
  console.log('合成普通话自测 · ' + voices.join('、') + ' · 共 ' + seconds.toFixed(1) + ' 秒。结果仅适用于这批合成音频。')
  for (const p of profiles) {
    const count = voices.length * phrases.length
    console.log(p.engine.status().model + ' · 去标点完全一致 ' + p.exact + '/' + count +
      ' · 字符编辑错误 ' + p.errors + '/' + chars + ' · 含启动共 ' + Math.round(p.ms) + ' 毫秒')
    assert.ok(p.exact > 0, '没有一句完整匹配，请检查模型和音频格式。')
  }
} finally {
  for (const p of profiles) p.engine.close()
  rmSync(scratch, {recursive:true, force:true})
}
