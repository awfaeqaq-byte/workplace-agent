import {createHash} from 'node:crypto'
import {existsSync, lstatSync, readFileSync} from 'node:fs'
import {join, resolve} from 'node:path'

export const speechDirectory = resolve(import.meta.dirname, '../../.local/meeting-asr')
export const speechModel = 'Zipformer Small · 中文 INT8'
export const speechRepo = 'csukuangfj/sherpa-onnx-streaming-zipformer-small-ctc-zh-int8-2025-04-01'
export const accurateRepo = 'csukuangfj/sherpa-onnx-zipformer-ctc-small-zh-int8-2025-07-16'
export const accurateAsset = {bytes: 62666860, sha256: '32e5f17cc9a77d480f8d94bda97b7cc7a40965b6651b35385813f561a74129c8'}
export const speechVersion = '2.0.4'
export const punctuationAsset = {bytes: 75519198, sha256: '65a3fb9f5ad7bfb96bf69e0dc4481df97f6ee60513c1d94ce981ba6effd524b1'}
export const speechAssets = {
  'model.int8.onnx': {bytes: 26342340, sha256: '68c9c943840f7d9cf3e8a4970ba50f404feb5277f611fa82b7e72267786fa84a'},
  'tokens.txt': {bytes: 13366, sha256: '6fed8c6c248516f38e7faa19404b57413e8ce259f1cbc1fa4aebc86eac32fdfd'},
  'test_wavs/0.wav': {bytes: 179646, sha256: '668bf8df51a10027b84d5d8816a1ce11ae93545538dc05cfe2aa6811d399c250'}
}
export const installSpeech = 'node scripts/meeting-speech.mjs install'
export const speechNative = 'sherpa-onnx-' + (process.platform === 'win32' ? 'win' : process.platform) + '-' + process.arch
export type SpeechStatus = {ready: boolean; model: string; detail: string}
type Asset = {bytes: number; sha256: string}

export function acousticModel(root: string) {
  const full = join(root, 'models/accurate.int8.onnx')
  return existsSync(full)
    ? {path: full, asset: accurateAsset, offline: true, name: 'Zipformer CTC · 普通话整段 INT8'}
    : {path: join(root, 'models/model.int8.onnx'), asset: speechAssets['model.int8.onnx'], offline: false, name: speechModel}
}

// Rehash after replacement or modification, never on every audio packet.
const verified = new Map<string, string>()
export function verifyAsset(path: string, asset: Asset) {
  try {
    const info = lstatSync(path, {bigint: true})
    if (!info.isFile() || info.size !== BigInt(asset.bytes)) return false
    const fingerprint = [asset.sha256, info.dev, info.ino, info.mtimeNs, info.ctimeNs].join('/')
    if (verified.get(path) === fingerprint) return true
    if (createHash('sha256').update(readFileSync(path)).digest('hex') !== asset.sha256) return false
    verified.set(path, fingerprint)
    return true
  } catch {
    return false
  }
}

export function inspectSpeech(root: string): SpeechStatus {
  const selected = acousticModel(root)
  const missing = (why: string) => ({ready: false, model: selected.name, detail: why + '。请在项目目录运行 ' + installSpeech +
    (selected.offline ? ' --accurate' : '')})
  try {
    for (const name of ['sherpa-onnx-node', speechNative]) {
      const pkg = join(root, 'node_modules', name, 'package.json')
      if (!lstatSync(pkg).isFile() || JSON.parse(readFileSync(pkg, 'utf8')).version !== speechVersion) {
        return missing('本机语音组件版本不匹配')
      }
    }
    for (const [name, entry] of [['sherpa-onnx-node', 'sherpa-onnx.js'], [speechNative, 'sherpa-onnx.node']]) {
      if (!lstatSync(join(root,'node_modules', name, entry)).isFile()) return missing('缺少本机语音组件')
    }
  } catch {
    return missing('尚未安装本机语音组件')
  }
  if (!verifyAsset(selected.path, selected.asset) || !verifyAsset(join(root,'models/tokens.txt'), speechAssets['tokens.txt'])) {
    return missing('中文模型缺失或校验失败')
  }
  const punct = join(root, 'models/punct.int8.onnx')
  const canPunctuate = verifyAsset(punct, punctuationAsset)
  const note = canPunctuate ? '标点由本机推断。' : existsSync(punct) ? '标点模型校验未通过，已停用标点。' : ''
  return {ready:true, model: selected.name + (canPunctuate ? ' + CT-Transformer' : ''),
    detail:'在本机离线识别普通话，混合声音不区分说话人。' + note + '请核对人名和时间。'}
}

// Only accept punctuation insertions. Preserve all original characters in order.
export function safePunctuation(raw: string, candidate: string) {
  if (!raw || candidate.length > 2 * raw.length + 1) return raw
  let pos = 0
  for (const c of candidate) {
    if (raw.startsWith(c, pos)) pos += c.length
    else {
      if (!'，。！？、；：'.includes(c) || !pos) return raw
      if (/[0-9０-９一二三四五六七八九十百千万亿零点]/.test(raw[pos-1]) &&
          /[0-9０-９一二三四五六七八九十百千万亿零点年月日时分秒%％元]/.test(raw[pos] ?? '')) return raw
    }
  }
  return pos === raw.length ? candidate : raw
}
