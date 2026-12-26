// XLSX is a ZIP container. Only extract explicitly requested XML parts, never
// write a file, and check real output against both the directory and our limits.
const MiB = 1024 * 1024
export const maxWorkbookBytes = 2 * MiB
const invalid = '工作簿已损坏、加密或不是常规 .xlsx 文件。请另存为普通 Excel 工作簿或 CSV。'
const tooLarge = '工作簿展开后超过限制（单项 4 MiB，合计 12 MiB）。请单独另存需要的数据。'
type Entry = { start: number; end: number; size: number; crc: number; compressed: boolean }

export function check(condition: unknown, message = invalid): asserts condition {
  if (!condition) throw new Error(message)
}

function decode(bytes: Uint8Array) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new Error('工作簿编码无法识别。请另存为标准 .xlsx 或 UTF-8 CSV。') }
}

const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0)
  return n
})
function crc32(bytes: Uint8Array) {
  let n = 0xffffffff
  for (const b of bytes) n = (n >>> 8) ^ table[(n ^ b) & 255]
  return (n ^ 0xffffffff) >>> 0
}

async function inflate(data: Uint8Array<ArrayBuffer>, size: number, signal?: AbortSignal) {
  let decoder: DecompressionStream
  try { decoder = new DecompressionStream('deflate-raw') }
  catch { throw new Error('此浏览器无法在本地解压工作簿。请更新浏览器或另存为 CSV。') }
  // Feed small slices. A forged directory must not turn a single large write
  // into an unbounded allocation in the browser's native decompressor.
  let offset = 0
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (offset >= data.length) controller.close()
      else {
        controller.enqueue(data.subarray(offset, offset + 1024))
        offset += 1024
      }
    }
  })
  const reader = stream.pipeThrough(decoder).getReader()
  const output = new Uint8Array(size)
  let length = 0
  try {
    for (;;) {
      signal?.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      length += value.length
      if (length > size) break
      output.set(value, length - value.length)
    }
  } catch {
    signal?.throwIfAborted()
    throw new Error(invalid)
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  signal?.throwIfAborted()
  check(length === size, '工作簿展开大小与目录不符，已停止读取。')
  return output
}

function directory(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const word = (p: number) => view.getUint16(p, true)
  const dword = (p: number) => view.getUint32(p, true)
  let finish = data.length - 22
  const lower = Math.max(0, finish - 65535)
  while (finish >= lower && (dword(finish) !== 0x06054b50 || finish + 22 + word(finish + 20) !== data.length)) finish--
  check(finish >= lower && !dword(finish + 4))
  const count = word(finish + 10), limit = dword(finish + 16)
  check(count && count === word(finish + 8) && limit + dword(finish + 12) === finish)
  check(count <= 256, '工作簿包含超过 256 个内部文件。请仅另存需要的工作表。')
  let pos = limit, total = 0
  const entries = new Map<string, Entry>(), names = new Set<string>()
  const spans: [number, number][] = []
  for (let i = 0; i < count; i++) {
    check(pos + 46 <= finish && dword(pos) === 0x02014b50 && !word(pos + 34))
    const flags = word(pos + 8), method = word(pos + 10), crc = dword(pos + 16)
    const packed = dword(pos + 20), size = dword(pos + 24), n = word(pos + 28), local = dword(pos + 42)
    const next = pos + 46 + n + word(pos + 30) + word(pos + 32)
    check(n > 0 && n <= 256 && next <= finish && !(flags & ~0x80e) && (method === 0 || method === 8))
    check((word(pos + 40) & 0xf000) !== 0xa000) // no links
    total += size
    check(size <= 4 * MiB && total <= 12 * MiB, tooLarge)
    const path = decode(data.subarray(pos + 46, pos + 46 + n))
    const parts = path.replace(/\/$/, '').split('/')
    check(/^[a-zA-Z0-9._\x5b\x5d/-]+$/.test(path) && parts.every(s => s && s !== '.' && s !== '..'))
    check(!names.has(path.toLowerCase()) && (!path.endsWith('/') || size === 0))
    names.add(path.toLowerCase())
    check(local + 30 <= limit && dword(local) === 0x04034b50 && word(local + 6) === flags && word(local + 8) === method)
    const start = local + 30 + n + word(local + 28), end = start + packed
    check(end <= limit && (method === 8 || packed === size) && word(local + 26) === n)
    check(data.subarray(local + 30, local + 30 + n).every((b, j) => b === data[pos + 46 + j]))
    const metadata = [crc, packed, size]
    check(metadata.every((v, j) => {
      const m = dword(local + 14 + 4 * j)
      return m === v || ((flags & 8) && m === 0)
    }))
    let tail = end
    if (flags & 8) {
      check(tail + 12 <= limit)
      if (dword(tail) === 0x08074b50) tail += 4
      check(tail + 12 <= limit && metadata.every((v, j) => dword(tail + j * 4) === v))
      tail += 12
    }
    spans.push([local, tail])
    entries.set(path, { start, end, size, crc, compressed: method === 8 })
    pos = next
  }
  spans.sort((a, b) => a[0] - b[0])
  check(pos === finish && spans.every(([start], i) => start === (i ? spans[i - 1][1] : 0)) && spans[count - 1][1] === limit)
  return entries
}

export async function openPackage(file: File, signal?: AbortSignal) {
  signal?.throwIfAborted()
  check(/\.xlsx$/i.test(file.name), '仅支持 .xlsx 文件。其他格式请先另存为普通 .xlsx 或 CSV。')
  check(file.size <= maxWorkbookBytes, '工作簿不能超过 2 MiB。请仅另存需要的数据。')
  let bytes: Uint8Array<ArrayBuffer>
  try { bytes = new Uint8Array(await file.arrayBuffer()) }
  catch { throw new Error('无法读取这个文件。请核对文件是否仍可用，然后重新选择。') }
  signal?.throwIfAborted()
  check(bytes.length === file.size)
  const entries = directory(bytes)
  return {
    has: (path: string) => entries.has(path),
    paths: [...entries.keys()],
    async text(path: string, abort?: AbortSignal) {
      abort?.throwIfAborted()
      const item = entries.get(path)
      check(item, '工作簿缺少必要的数据或索引。请重新导出 .xlsx。')
      const part = bytes.subarray(item.start, item.end)
      const raw = item.compressed ? await inflate(part, item.size, abort) : part
      check(crc32(raw) === item.crc, '工作簿内容校验失败。请尝试重新保存后再导入。')
      return decode(raw)
    }
  }
}
