import { request } from 'node:http'
import { z } from 'zod'
import { parseRecord } from './json.ts'

export type Purpose = 'eval' | 'review'
export function localSettings(purpose: Purpose) {
  const key = purpose === 'eval' ? 'NEXUS_LOCAL_EVAL' : 'NEXUS_LOCAL_REVIEW'
  if (process.env[key] !== '1') throw new Error(`未开启本机推理。请设置 ${key}=1`)
  const base = process.env.NEXUS_LOCAL_BASE_URL ?? ''
  // No hostname resolution, credentials, redirects, arbitrary paths, or proxy support.
  const match = /^http:\/\/(127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})\/v1\/?$/.exec(base)
  if (!match || Number(match[2]) > 65535) throw new Error('模型地址仅允许 http://127.0.0.1:端口/v1 或 http://[::1]:端口/v1')
  const model = process.env.NEXUS_LOCAL_MODEL
  if (!model || !/^[\p{L}\p{N}_.:/@+ -]{1,150}$/u.test(model) || model !== model.trim()) throw new Error('请设置有效的 NEXUS_LOCAL_MODEL')
  const timeout = Number(process.env.NEXUS_LOCAL_TIMEOUT_MS ?? '60000')
  if (!Number.isInteger(timeout) || timeout < 100 || timeout > 600_000) throw new Error('模型时限须为 100 到 600000 之间的毫秒数')
  return { model, timeout, base: base.replace(/\/$/, ''), host: match[1] === '[::1]' ? '::1' : match[1], port:Number(match[2]) }
}
type Settings = ReturnType<typeof localSettings>

function post(config: Settings, body: string, signal: AbortSignal) {
  // Only the optional bundled launcher creates this one-run local secret.
  // Do not inherit provider keys, cookies or request headers from the caller.
  const key=process.env.NEXUS_MODEL_SESSION_KEY
  const signed=config.host==='127.0.0.1' && String(config.port)===process.env.NEXUS_MODEL_SESSION_PORT
    && typeof key==='string' && /^[0-9a-f]{64}$/.test(key)
  return new Promise<string>((resolve,reject) => {
    const req = request({
      hostname:config.host, port:config.port, method:'POST', path:'/v1/chat/completions',
      agent:false, signal, headers:{'content-type':'application/json','content-length':Buffer.byteLength(body),
        ...(signed?{authorization:'Bearer '+key}:{})},
    }, res => {
      if (res.statusCode !== 200) {
        res.destroy()
        reject(new Error(`模型服务 HTTP ${res.statusCode}，已停止本次请求`))
        return
      }
      const chunks:Buffer[] = []
      let size = 0
      res.on('error', () => reject(new Error('本机模型应答中断')))
      res.on('data', (chunk:Buffer) => {
        size += chunk.length
        if (size > 512_000) {
          res.destroy()
          reject(new Error('本机模型响应超出上限'))
          return
        }
        chunks.push(chunk)
      })
      res.on('end',()=>resolve(Buffer.concat(chunks).toString('utf8')))
    })
    req.on('error',()=>reject(new Error('无法连接本机模型')))
    req.end(body)
  })
}

const wireResponse = z.object({
  choices: z.array(z.object({
    finish_reason:z.string().nullable().optional(),
    message:z.object({
      content:z.string().nullable().optional(),
      tool_calls:z.array(z.unknown()).nullish(),
      function_call:z.unknown().optional(),
    }),
  })).length(1),
})

/** A one-turn, stateless Mastra run. Never passes SDK headers or process credentials to the endpoint. */
export async function oneTurn(purpose: Purpose, instructions:string, input:object, parent?:AbortSignal) {
  const config = localSettings(purpose)
  const timeout = AbortSignal.timeout(config.timeout)
  const signal = parent ? AbortSignal.any([parent,timeout]) : timeout
  signal.throwIfAborted()
  const [{Agent},{noopLogger},{createOpenAICompatible}] = await Promise.all([
    import('@mastra/core/agent'), import('@mastra/core/logger'), import('@ai-sdk/openai-compatible'),
  ])
  signal.throwIfAborted()
  let raw:string|null = null
  let violation = false
  let fail:string|undefined
  let requested = false
  const provider = createOpenAICompatible({
    name:'nexus-loopback', baseURL:config.base,
    fetch: async (target,init) => {
      signal.throwIfAborted()
      if (String(target) !== config.base+'/chat/completions' || init?.method !== 'POST' ||
          requested || typeof init.body !== 'string') throw new Error('模型请求与本机授权不符')
      requested = true
      const packet = JSON.parse(init.body)
      if (packet.model !== config.model || packet.tools?.length || packet.functions?.length || packet.stream ||
          !Array.isArray(packet.messages) || !packet.messages.every((m:{role:string}) => ['system','user','developer'].includes(m.role))) {
        throw new Error('拒绝带工具、会话历史或未授权模型的请求')
      }
      try {
        const body = await post(config, JSON.stringify({
          model:config.model, messages:packet.messages, temperature:0, max_tokens:2048, stream:false,
        }), signal)
        const response = wireResponse.safeParse(parseRecord(body))
        if (!response.success) throw new Error('本机服务未返回标准 Chat Completions 消息')
        const {message,finish_reason} = response.data.choices[0]
        raw = message.content ?? null
        violation = Boolean(message.tool_calls?.length || message.function_call || finish_reason === 'tool_calls' || finish_reason === 'function_call')
        if (violation) throw new Error('模型请求了禁用的工具，已拦截')
        if (finish_reason && finish_reason !== 'stop') throw new Error('本机模型输出不完整')
        if (!raw || raw.length > 32_768) throw new Error('本机模型答复为空或过长')
        return new Response(body, {status:200, headers:{'content-type':'application/json'}})
      } catch (err) {
        fail = err instanceof SyntaxError ? '本机模型响应不是有效 JSON' : err instanceof Error ? err.message : '本机模型调用失败'
        throw new Error(fail)
      }
    },
  })
  const agent = new Agent({
    id:'nexus-'+purpose, name:'Nexus 本机复核', instructions, model:provider.chatModel(config.model),
    maxRetries:0, tools:{},
  })
  agent.__setLogger(noopLogger)
  try {
    const result = await agent.generate(JSON.stringify(input), {
      abortSignal:signal, maxSteps:1, activeTools:[], toolChoice:'none', maxProcessorRetries:0,
      modelSettings:{temperature:0,maxOutputTokens:2048,maxRetries:0},
    })
    signal.throwIfAborted()
    if (!requested || fail || raw===null || result.text.trim() !== String(raw).trim() || result.toolCalls?.length || result.error) {
      throw new Error('未收到可复核的模型文本')
    }
    return {raw: String(raw), error:null, violation}
  } catch {
    const error = timeout.aborted ? '本机模型调用超时' : parent?.aborted ? '本次推理已取消' : fail ?? '本机模型协议错误或无法生成'
    const retained:string|null = raw
    return {raw:retained === null ? null : String(retained).slice(0,32_768), error, violation}
  }
}
