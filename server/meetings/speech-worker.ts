import {createRequire} from 'node:module'
import {join} from 'node:path'
import {acousticModel, inspectSpeech, safePunctuation, punctuationAsset, verifyAsset} from './speech-assets.ts'

// Native code stays out of the web server. All communication is over private IPC.
const root = process.cwd()
if (!process.send || !inspectSpeech(root).ready) process.exit(1)
const sherpa = createRequire(import.meta.url)(join(root, 'node_modules/sherpa-onnx-node/sherpa-onnx.js'))
const selected = acousticModel(root)
const Recognizer = selected.offline ? sherpa.OfflineRecognizer : sherpa.OnlineRecognizer
const recognizer = new Recognizer({
  featConfig: {sampleRate: 16000, featureDim: 80},
  modelConfig: {
    [selected.offline ? 'zipformerCtc' : 'zipformer2Ctc']: {model: selected.path},
    tokens: join(root, 'models/tokens.txt'), numThreads: 2, provider: 'cpu', debug: 0
  }
})
const punctFile = join(root, 'models/punct.int8.onnx')
const punctuation = verifyAsset(punctFile, punctuationAsset)
  ? new sherpa.OfflinePunctuation({model: {ctTransformer: punctFile, numThreads: 1, provider: 'cpu', debug: 0}})
  : undefined

function decode(pcm: Buffer) {
  // This is an independent audio segment. Never share stream state across roles or meetings.
  const stream = recognizer.createStream()
  // The streaming decoder needs 800 ms of trailing silence to flush partial words.
  const samples = new Float32Array(pcm.length / 2 + (selected.offline ? 0 : 12800))
  try {
    for (let i = 0; i < pcm.length; i += 2) samples[i / 2] = pcm.readInt16LE(i) / 32768
    stream.acceptWaveform({sampleRate: 16000, samples})
    if (selected.offline) recognizer.decode(stream)
    else {
      stream.inputFinished()
      while (recognizer.isReady(stream)) recognizer.decode(stream)
    }
    const text = String(recognizer.getResult(stream).text ?? '').trim()
    if (!text || !punctuation) return text
    try {
      return safePunctuation(text, punctuation.addPunct(text))
    } catch {
      return text
    }
  } finally {
    pcm.fill(0)
    samples.fill(0)
  }
}

process.once('disconnect', () => process.exit(0))
process.on('message', ({id, pcm}: {id: number; pcm: Buffer}) => {
  if (!Number.isSafeInteger(id) || !Buffer.isBuffer(pcm) || pcm.length < 8000 || pcm.length > 800000 || pcm.length % 2) {
    process.exit(1)
  }
  try {
    process.send?.({id, text: decode(pcm)})
  } catch {
    process.send?.({id, error: true})
  }
})
