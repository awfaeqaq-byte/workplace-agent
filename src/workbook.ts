import { check, openPackage } from './workbook-zip.ts'
import { children, counted, enabled, formats, hasElement, one, only, relations, uint, workbookIndex, xml } from './workbook-xml.ts'
import { dateValue, numberValue, plainText, table, tooLong, unsupportedFormat, type Format } from './workbook-values.ts'

const invalid = '表内有重复、错位或无法对应的单元格。请重新导出单一明细表。'
const bounds = '仅支持前 1000 行（含表头）和 60 列，请另存需要的数据。不会截取部分记录。'
const hidden = '本表包含隐藏或折叠的行列。请复制允许使用的可见单元格，粘贴为值后另存新表。'
const formula = '本表包含公式或公式缓存。请在表格软件中核对结果，再将所需数据粘贴为值并另存新表。'
type Package = Awaited<ReturnType<typeof openPackage>>
type Index = Awaited<ReturnType<typeof workbookIndex>>

// Read visible text only, without phonetic annotations, formatting or links.
function richText(node: Element) {
  const plain = one(node, 't'), runs = children(node, 'r')
  check(!(plain && runs.length) && runs.length <= 256 && Array.from(node.children).every(
    x => x.namespaceURI === node.namespaceURI && ['t', 'r', 'rPh', 'phoneticPr'].includes(x.localName)
  ), invalid)
  const parts = plain ? [plain] : runs.map(r => one(r, 't'))
  let text = ''
  for (const part of parts) {
    check(part && !part.childElementCount, invalid)
    text += part.textContent ?? ''
    check(text.length <= 2048, '单个单元格超过 2048 字符，请缩短长文本。')
  }
  return plainText(text)
}

function visible(el: Element, dimensions: string[]) {
  check(!enabled(el.getAttribute('hidden')) && !enabled(el.getAttribute('collapsed')) && !enabled(el.getAttribute('zeroHeight')), hidden)
  for (const attr of dimensions) {
    const value = el.getAttribute(attr)
    if (value !== null) check(Number.isFinite(Number(value)) && Number(value) > 0, hidden)
  }
}

function verifySheet(root: Element) {
  check(!hasElement(root, 'hyperlink', 'oleObjects', 'drawing', 'picture', 'controls', 'webPublishItems', 'externalReference'),
    '本表含链接、图片或嵌入对象。请另存普通数据后重试。')
  check(!hasElement(root, 'mergeCell', 'mergeCells'), '合并单元格无法逐列核对，请取消合并并补齐列名和数据。')
  check(!hasElement(root, 'filterColumn', 'customSheetViews', 'AlternateContent', 'conditionalFormatting'),
    '本表含筛选、条件格式或多种视图，无法确认可见值。请复制所需的可见单元格后粘贴为值。')
  const defaults = one(root, 'sheetFormatPr')
  if (defaults) visible(defaults, ['defaultRowHeight', 'defaultColWidth'])
  for (const view of children(one(root, 'sheetViews'), 'sheetView')) {
    check(enabled(view.getAttribute('showZeros') ?? 'true'), '工作表已隐藏零值，无法区分空白和 0。请开启显示零值后重新导出。')
  }
  const columns = new Map<number, number>()
  for (const group of children(root, 'cols')) {
    for (const col of only(group, 'col')) {
      visible(col, ['width'])
      const first = uint(col.getAttribute('min'), 16384), last = uint(col.getAttribute('max'), 16384)
      check(first > 0 && first <= last, invalid)
      const style = uint(col.getAttribute('style') ?? '0', 2047)
      for (let c = first; c <= Math.min(last, 60); c++) {
        check(!columns.has(c), invalid)
        columns.set(c, style)
      }
    }
  }
  const data = one(root, 'sheetData')
  check(data && root.getElementsByTagNameNS('*', 'sheetData').length === 1, invalid)
  const rows = only(data, 'row')
  check(rows.length <= 1000, bounds)
  for (const row of rows) visible(row, ['ht'])
  const expression = root.getElementsByTagNameNS('*', 'f').item(0)
  const ref = expression?.parentElement?.getAttribute('r')
  const origin = ref && /^[A-Z]{1,3}[1-9]\d{0,6}$/.test(ref) ? '单元格 ' + ref + ' · ' : ''
  check(!expression && !hasElement(root, 'formula', 'arrayFormula', 'calculatedColumnFormula'), origin + formula)
  return { rows, columns }
}

function sharedValues(pkg: Package, index: Index, signal?: AbortSignal) {
  const values = new Map<number, string>()
  let strings: Element[] | undefined
  return async (key: number) => {
    const cached = values.get(key)
    if (cached !== undefined) return cached
    if (!strings) {
      check(index.strings, '找不到共享文本索引，请重新另存为 .xlsx。')
      const sst = await xml(pkg, index.strings, 'sst', signal)
      check(sst.childElementCount <= 20000, '工作簿的共享文本超过 20000 项。请仅另存需要的数据。')
      strings = counted(sst, 'si', 'uniqueCount')
    }
    check(strings[key], '单元格对应的共享文本不存在，请重新另存为 .xlsx。')
    const text = richText(strings[key])
    values.set(key, text)
    return text
  }
}

async function cellValue(cell: Element, kind: Format, shared: (n: number) => Promise<string>, index: Index) {
  const t = cell.getAttribute('t') ?? 'n'
  // Some writers use str for every literal. Permit that spelling only in the
  // absence of formulas, cell metadata and calculation-chain references.
  check(t !== 'str' || index.plainStrings, formula)
  check(t !== 'e', '本表包含错误值，请先修正 #N/A、#DIV/0! 等单元格。')
  check(!cell.hasAttribute('cm') && !cell.hasAttribute('vm') && cell.childElementCount <= 1, invalid)
  const value = one(cell, t === 'inlineStr' ? 'is' : 'v')
  if (!value) {
    check(!cell.childElementCount, invalid)
    return ''
  }
  check(kind !== 'unsupported', unsupportedFormat)
  if (t === 'inlineStr') return richText(value)
  check(!value.childElementCount, invalid)
  const raw = (value.textContent ?? '').trim()
  if (!raw) return ''
  if (t === 'str') return plainText(raw)
  if (t === 's') return shared(uint(raw, 19999, '单元格共享文本索引无效。'))
  if (t === 'n') return numberValue(raw, kind, index.use1904)
  if (t === 'd') return dateValue(raw)
  if (t === 'b' && (raw === '1' || raw === '0')) return raw === '1' ? 'TRUE' : 'FALSE'
  throw new Error('本表含不支持的单元格类型，请只保留普通文本、数值、日期和百分比。')
}

async function read(pkg: Package, index: Index, id: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const sheet = index.sheets.find(s => s.id === id)
  check(sheet, '请先选择一张可见工作表。')
  const rels = sheet.path.replace('worksheets/', 'worksheets/_rels/') + '.rels'
  if (pkg.has(rels)) await relations(pkg, rels, signal)
  const root = await xml(pkg, sheet.path, 'worksheet', signal)
  const { rows, columns } = verifySheet(root)
  const styles = await formats(pkg, index.styles, signal)
  const shared = sharedValues(pkg, index, signal)
  const grid: string[][] = []
  let previous = 0, length = 0
  for (const row of rows) {
    signal?.throwIfAborted()
    const rowNumber = uint(row.getAttribute('r'), 1000, bounds)
    check(rowNumber > previous, invalid)
    previous = rowNumber
    const rowStyle = uint(row.getAttribute('s') ?? '0', 2047)
    check(row.childElementCount <= 60, bounds)
    const values: string[] = []
    for (const cell of only(row, 'c')) {
      const ref = cell.getAttribute('r')?.match(/^([A-Z]{1,2})([1-9][0-9]{0,3})$/)
      check(ref && Number(ref[2]) === rowNumber, invalid)
      const col = [...ref[1]].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0)
      check(col <= 60, bounds)
      check(col > values.length, invalid)
      while (values.length + 1 < col) values.push('')
      const colStyle = columns.get(col) ?? 0
      const explicit = cell.getAttribute('s')
      check(explicit !== null || !rowStyle || !colStyle || rowStyle === colStyle, unsupportedFormat)
      const style = explicit !== null ? uint(explicit, 2047) : rowStyle || colStyle
      check(styles[style], '单元格引用的样式不存在。请重新保存文件。')
      let value: string
      try {
        value = await cellValue(cell, styles[style], shared, index)
      } catch (error) {
        signal?.throwIfAborted()
        throw new Error('单元格 ' + ref[0] + ' · ' + (error instanceof Error ? error.message : invalid))
      }
      length += value.length
      check(length <= 30000, tooLong)
      values.push(value)
    }
    while (values.length && !values.at(-1)) values.pop()
    if (values.length) grid.push(values)
  }
  signal?.throwIfAborted()
  return { ...table(grid), skipped: previous - grid.length }
}

export async function openWorkbook(file: File, signal?: AbortSignal) {
  const pkg = await openPackage(file, signal)
  const index = await workbookIndex(pkg, signal)
  return {
    sheets: index.sheets.map(({ id, name }) => ({ id, name })),
    hiddenCount: index.hiddenCount,
    readSheet: (id: string, abort?: AbortSignal) => read(pkg, index, id, abort ?? signal)
  }
}
export type Workbook = Awaited<ReturnType<typeof openWorkbook>>
export type SheetPreview = Awaited<ReturnType<Workbook['readSheet']>>
