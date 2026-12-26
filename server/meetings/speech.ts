import {fork, type ChildProcess} from 'node:child_process'
import {inspectSpeech, speechDirectory, type SpeechStatus} from './speech-assets.ts'

type Job = {
  id: number; model: string; pcm: Buffer; resolve: (text: string) => void; reject: (err: Error) => void
  timer: NodeJS.Timeout; signal?: AbortSignal; abort: () => void
}
type Settings = {
  directory?: string; worker?: URL; status?: () => SpeechStatus
  timeoutMs?: number; idleMs?: number; capacity?: number
}
const cancelled = () => new DOMException('本机听写已取消。', 'AbortError')
const failed = () => new Error('本机听写进程异常，请运行 node scripts/meeting-speech.mjs check 后重试。')
const silence = Buffer.alloc(800000)

export function createSpeechEngine({
  directory = speechDirectory, worker = new URL('./speech-worker.ts', import.meta.url),
  status = () => inspectSpeech(directory), timeoutMs = 15000, idleMs = 60000, capacity = 8
}: Settings = {}) {
  const queue: Job[] = []
  let active: Job | undefined, child: ChildProcess | undefined, idle: NodeJS.Timeout | undefined
  let next = 0
  let loaded = ''

  function stop() {
    clearTimeout(idle)
    const proc = child
    child = undefined
    if (proc && proc.exitCode === null && !proc.killed) proc.kill('SIGKILL')
  }

  function settle(job: Job, error?: Error, text = '') {
    clearTimeout(job.timer)
    job.signal?.removeEventListener('abort', job.abort)
    job.pcm.fill(0)
    if (error) job.reject(error)
    else job.resolve(text)
  }

  function cancel(job: Job, error: Error) {
    if (active === job) {
      active = undefined
      stop()
    } else {
      const index = queue.indexOf(job)
      if (index < 0) return
      queue.splice(index, 1)
    }
    settle(job, error)
    pump()
  }

  function launch() {
    const proc = fork(worker, [], {
      cwd: directory, serialization: 'advanced', stdio: 'ignore',
      env: process.platform === 'win32' ? {SystemRoot: process.env.SystemRoot} : {},
      execArgv: [], windowsHide: true
    })
    const failure = () => {
      if (child !== proc) return
      if (active) cancel(active, failed())
      else stop()
    }
    proc.once('exit', failure)
    proc.on('error', failure)
    proc.on('disconnect', failure)
    proc.on('message', (reply: {id?: number; text?: unknown; error?: unknown}) => {
      if (proc !== child || !active) return
      if (reply?.id !== active.id || reply.error || typeof reply.text !== 'string' || reply.text.length > 4000) {
        failure()
        return
      }
      const done = active
      active = undefined
      settle(done, undefined, reply.text.trim())
      pump()
    })
    return proc
  }

  function pump() {
    if (active) return
    clearTimeout(idle)
    active = queue.shift()
    if (!active) {
      if (child) {
        child.unref()
        child.channel?.unref()
        idle = setTimeout(stop, idleMs)
        idle.unref()
      }
      return
    }
    const job = active
    try {
      if (child && loaded !== job.model) stop()
      child ??= launch()
      loaded = job.model
      child.ref()
      child.channel?.ref()
      child.send({id: job.id, pcm: job.pcm}, error => {
        if (error && active === job) cancel(job, failed())
      })
    } catch {
      cancel(job, failed())
    }
  }

  async function transcribe(pcm: Buffer, signal?: AbortSignal): Promise<string> {
    if (!Buffer.isBuffer(pcm) || pcm.length < 8000 || pcm.length > 800000 || pcm.length % 2) {
      throw new RangeError('请提交 0.25 至 25 秒的单声道 16 kHz PCM16LE 音频。')
    }
    if (signal?.aborted) throw cancelled()
    const state = status()
    if (!state.ready) throw new Error(state.detail)
    if (pcm.equals(silence.subarray(0, pcm.length))) return ''
    if (queue.length + Number(Boolean(active)) >= capacity) throw new Error('本机听写繁忙，请稍后重试。')
    return new Promise<string>((resolve, reject) => {
      const job: Job = {
        id: ++next, model: state.model, pcm: Buffer.from(pcm), resolve, reject, signal,
        abort: () => cancel(job, cancelled()),
        timer: setTimeout(() => cancel(job, new Error('本机听写超时，请缩短音频后重试。')), timeoutMs)
      }
      signal?.addEventListener('abort', job.abort, {once:true})
      queue.push(job)
      pump()
    })
  }

  function close() {
    stop()
    const why = new Error('本机听写已关闭。')
    if (active) settle(active, why)
    active = undefined
    for (const job of queue.splice(0)) settle(job, why)
  }
  return {status, transcribe, close}
}

const service = createSpeechEngine()
export const speechStatus = service.status
export const transcribeSpeech = service.transcribe
export const closeSpeech = service.close
