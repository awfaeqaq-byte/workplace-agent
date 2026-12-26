import { check } from './workbook-zip.ts'

export const tooLong = '本表转换后超过 30000 字符。请只另存需要的列和时段，不会自动截断。'
export const unsupportedFormat = '包含无法可靠转换的格式。请把单位写入列名，编号改成文本，金额改成普通数字后重试。'
export type Format = 'number' | 'percent' | 'date' | 'unsupported'

// Preserve underlying numbers. Do not drop the meaning of a unit, scaling
// comma, conditional section, hidden value, or zero-padded identifier.
export function formatKind(id: number, custom?: string): Format {
  if (custom === undefined) {
    if ([0, 1, 2, 3, 4, 11, 37, 38, 39, 40, 48, 49].includes(id)) return 'number'
    if (id === 9 || id === 10) return 'percent'
    if ([14, 15, 22, 30, 31].includes(id)) return 'date'
    return 'unsupported'
  }
  const format = custom.trim().toLowerCase()
  if (format === 'general' || format === '@') return 'number'
  if (/^(?:#,##)?0(?:\.[0#]+)?%?$/.test(format)) return format.endsWith('%') ? 'percent' : 'number'
  const date = format.replace(/^\[\$-[a-z0-9-]+\]/, '').replace(/"([年月日./ -])"/g, '$1').replace(/\\([./ -])/g, '$1')
  const clock = date.replace(/\s+h{1,2}:mm(?::ss)?(?: am\/pm)?$/, '')
  if (/^(?:y{2,4}[-/. ]m{1,4}[-/. ]d{1,2}|y{2,4}年m{1,2}月d{1,2}日|m{1,4}[-/. ]d{1,2}[-/. ]y{2,4}|d{1,2}[-/. ]m{1,4}[-/. ]y{2,4})$/.test(clock)) return 'date'
  return 'unsupported'
}

const badDate = '日期无法确认或含非零时间。请转成明确的年-月-日，时间另列为文本。'
const badNumber = '数字无效或精度过高。长编号请按文本保存。'
export function dateValue(raw: string) {
  const day = /^(\d{4}-\d\d-\d\d)(?:T00:00:00(?:\.0+)?Z?)?$/.exec(raw)?.[1]
  check(day && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day, badDate)
  return day
}

function calendarDay(serial: number, use1904: boolean) {
  // Excel's original calendar includes a fictional 1900-02-29 (day 60).
  check(Number.isInteger(serial) && serial < 3_000_000 && (use1904 ? serial >= 0 : serial > 0 && serial !== 60), badDate)
  const origin = use1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31)
  const date = new Date(origin + (serial - Number(!use1904 && serial > 60)) * 86_400_000)
  check(date.getUTCFullYear() <= 9999, badDate)
  return date.toISOString().slice(0, 10)
}

export function numberValue(raw: string, kind: Format, use1904 = false) {
  const value = raw.trim()
  if (!value) return ''
  check(kind !== 'unsupported', unsupportedFormat)
  check(value.length <= 64 && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d{1,3})?$/i.test(value), badNumber)
  const n = Number(value)
  check(Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER, badNumber)
  // Move the decimal point rather than multiply a float (0.29 → 29%, never
  // 28.999999999999996%). The monitor expects ordinary decimal notation.
  const [base, exponent] = value.replace(/^[+-]/, '').toLowerCase().split('e')
  const [whole, fraction = ''] = base.split('.')
  const digits = whole + fraction
  const dot = whole.length + Number(exponent ?? 0) + (kind === 'percent' ? 2 : 0)
  check(dot >= -32 && dot <= 64 && (n !== 0 || !/[1-9]/.test(digits)), badNumber)
  const left = digits.slice(0, Math.max(0, dot)).padEnd(dot, '0').replace(/^0+/, '') || '0'
  const right = ('0'.repeat(Math.max(0, -dot)) + digits.slice(Math.max(0, dot))).replace(/0+$/, '')
  if (kind === 'date') {
    check(!right, badDate)
    return calendarDay(n, use1904)
  }
  const text = (n < 0 ? '-' : '') + left + (right ? '.' + right : '')
  check(Math.abs(Number(text)) <= Number.MAX_SAFE_INTEGER, badNumber)
  return text + (kind === 'percent' ? '%' : '')
}

export function plainText(raw: string) {
  check(raw.length <= 2048, '单个单元格超过 2048 字符，请缩短长文本。')
  check(!/[\p{Cf}]|(?![\t\r\n])\p{Cc}|_x[0-9a-f]{4}_/iu.test(raw), '表内含不可见控制符，请清理后再导入。')
  const text = raw.trim().replace(/\r\n?/g, '\n')
  check(!/^[=+\-@＝＋－＠]/.test(text) || /^(?:-{1,2}|[+-](?:\d+(?:\.\d+)?|\.\d+)%?)$/.test(text), '文本开头类似公式。请移除表达式，仅保留普通数据。')
  return text
}

function escapeCell(value: string) {
  return /[",\n\r\t]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value
}

export function table(grid: string[][]) {
  check(grid.length >= 2, '请提供一行表头和至少一行数据。')
  const header = grid[0]
  check(header.length >= 2 && header.length <= 60 && new Set(header).size === header.length &&
    header.every(v => v && v.length <= 60 && !/[\t\r\n]/.test(v)), '首行需有 2 至 60 个非空且不重复的列名，每个最多 60 字，无制表符和换行。')
  let blanks = 0
  const rows = grid.map(row => {
    check(row.length <= header.length, '有数据列超出表头。请补齐列名后重试。')
    return Array.from({ length: header.length }, (_, i) => {
      const value = row[i] ?? ''
      if (!value) blanks++
      return value
    })
  })
  const csv = rows.map(row => row.map(escapeCell).join(',')).join('\n')
  check(csv.length <= 30000, tooLong)
  return { rows, csv, blanks }
}
