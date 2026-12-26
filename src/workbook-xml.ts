import { check, openPackage } from './workbook-zip.ts'
import { formatKind, type Format } from './workbook-values.ts'

type Package = Awaited<ReturnType<typeof openPackage>>
const base = 'http://schemas.openxmlformats.org/'
const sheetNS = base + 'spreadsheetml/2006/main'
const relNS = base + 'officeDocument/2006/relationships'
const packageNS = base + 'package/2006/'
const types = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
const invalid = '工作簿的结构或数据映射异常，请另存为普通 .xlsx 或 CSV。'
const active = '不导入宏、外部链接、嵌入对象或自动刷新的数据。请另存仅包含普通单元格的副本。'
const tooComplex = '工作簿内部结构过于复杂，请减少工作表、格式或字符种类后重试。'

// XML remains detached. Do not give a parser a DTD, processing instruction,
// stylesheet or active content, and never build HTML from cell strings.
export async function xml(pkg: Package, path: string, tag: string, signal?: AbortSignal, ns = sheetNS) {
  const text = await pkg.text(path, signal)
  signal?.throwIfAborted()
  const body = text.replace(/^\s*<\?xml\s[^<>?]{1,160}\?>/, '')
  check(!/<[!?]|<(?:[\w-]+:)?(?:svg|script|style|html|img|image|iframe|object|embed|link|include)\b/i.test(body), active)
  const cap = ['worksheet', 'sst'].includes(tag) ? 80000 : tag === 'styleSheet' ? 20000 : 4096
  let count = 0
  for (let at = body.indexOf('<'); at >= 0; at = body.indexOf('<', at + 1)) check(++count <= cap, tooComplex)
  const doc = new DOMParser().parseFromString(body, 'application/xml')
  const root = doc.documentElement
  check(root.localName === tag && root.namespaceURI === ns && !doc.getElementsByTagNameNS('*', 'parsererror').length, invalid)
  return root
}

export function children(node: Element | undefined, tag: string) {
  if (!node) return []
  return Array.from(node.children).filter(el => el.localName === tag && el.namespaceURI === node.namespaceURI)
}
export function one(node: Element | undefined, tag: string) {
  const found = children(node, tag)
  check(found.length <= 1, invalid)
  return found[0] as Element | undefined
}
export function only(node: Element, tag: string) {
  const items = children(node, tag)
  check(items.length === node.childElementCount, invalid)
  return items
}
export function counted(node: Element, tag: string, attr = 'count') {
  const items = only(node, tag)
  const count = node.getAttribute(attr)
  check(count === null || uint(count, 0xffffffff) === items.length, '工作簿的格式或共享文本索引数量与实际不符，请重新导出。')
  return items
}
export function uint(text: string | null, max: number, error = invalid) {
  check(text !== null && /^\d{1,10}$/.test(text) && Number(text) <= max, error)
  return Number(text)
}
export function enabled(text?: string | null) {
  if (text == null || text === '0' || text === 'false') return false
  check(text === '1' || text === 'true', invalid)
  return true
}
export function hasElement(root: Element, ...names: string[]) {
  return names.some(name => root.getElementsByTagNameNS('*', name).length > 0)
}

export async function relations(pkg: Package, path: string, signal?: AbortSignal) {
  const root = await xml(pkg, path, 'Relationships', signal, packageNS + 'relationships')
  const result = new Map<string, { type: string; target: string }>()
  for (const rel of only(root, 'Relationship')) {
    const id = rel.getAttribute('Id'), type = rel.getAttribute('Type'), target = rel.getAttribute('Target')
    check(id && /^[A-Za-z_][\w.-]{0,127}$/.test(id) && !result.has(id) && type && target, invalid)
    check((rel.getAttribute('TargetMode') ?? 'Internal') === 'Internal' && !/externalLink|hyperlink|vbaProject|macroSheet|oleObject|connections|attachedTemplate|queryTable/i.test(type), active)
    check(target.length <= 256 && /^\/?[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(target) && !target.split('/').some(s => s === '.' || s === '..'), active)
    result.set(id, { type, target })
  }
  return result
}

// OPC resolves a part-specific Override before its extension's Default. Some
// writers declare the workbook type as the default for all XML parts.
function contentTypes(manifest: Element) {
  const overrides = new Map<string, string>(), defaults = new Map<string, string>()
  for (const entry of manifest.children) {
    const type = entry.getAttribute('ContentType')
    check(type && type.length <= 256 && !/macro|vba|externalLink|activeX|oleObject/i.test(type), active)
    check(entry.namespaceURI === manifest.namespaceURI && !entry.childElementCount, invalid)
    if (entry.localName === 'Default') {
      const ext = entry.getAttribute('Extension')?.toLowerCase()
      check(ext && /^[a-z0-9_-]{1,32}$/.test(ext) && !defaults.has(ext) && !entry.hasAttribute('PartName'), invalid)
      defaults.set(ext, type)
    } else {
      const path = entry.getAttribute('PartName')?.toLowerCase()
      check(path && path.startsWith('/') && entry.localName === 'Override' && !overrides.has(path) && !entry.hasAttribute('Extension'), invalid)
      overrides.set(path, type)
    }
  }
  return (path: string) => overrides.get(path.toLowerCase()) ?? defaults.get(path.slice(path.lastIndexOf('.') + 1).toLowerCase())
}

export async function workbookIndex(pkg: Package, signal?: AbortSignal) {
  check(!pkg.paths.some(name => /(?:\.bin$|\/(?:vba|macrosheets?|intlmacrosheet|externalLinks?|embeddings|activeX|connections\.|queryTables?|ctrlProps|pivotCache|oleObject))/i.test(name)), active)
  const content = contentTypes(await xml(pkg, '[Content_Types].xml', 'Types', signal, packageNS + 'content-types'))
  const roots = await relations(pkg, '_rels/.rels', signal)
  const office = [...roots.values()].filter(r => r.type === relNS + '/officeDocument')
  check(office.length === 1 && /^\/?xl\/workbook\.xml$/.test(office[0].target) && content('/xl/workbook.xml') === types + 'sheet.main+xml', invalid)
  const book = await xml(pkg, 'xl/workbook.xml', 'workbook', signal)
  check(!hasElement(book, 'externalReferences', 'externalReference'), active)
  const use1904 = enabled(one(book, 'workbookPr')?.getAttribute('date1904'))
  const links = await relations(pkg, 'xl/_rels/workbook.xml.rels', signal)
  const plainStrings = !pkg.paths.some(path => /^xl\/(?:calcChain\.xml|metadata\.xml|richData\/)/i.test(path)) &&
    ![...links.values()].some(r => /\/(?:calcChain|sheetMetadata|richData)/i.test(r.type))
  const lookup = (target: string) => target.startsWith('/') ? target.slice(1) : 'xl/' + target
  function resource(kind: 'styles' | 'sharedStrings') {
    const parts = [...links.values()].filter(r => r.type === relNS + '/' + kind)
    if (!parts.length) return
    const path = lookup(parts[0].target)
    check(parts.length === 1 && path === 'xl/' + kind + '.xml' && content('/' + path) === types + kind + '+xml' && pkg.has(path), invalid)
    return path
  }
  check(book.getElementsByTagNameNS('*', 'sheets').length === 1, invalid)
  const list = one(book, 'sheets')
  check(list && list.childElementCount <= 64, tooComplex)
  const names = new Set<string>(), numbers = new Set<number>(), paths = new Set<string>()
  const sheets: { id: string; name: string; path: string }[] = []
  let hiddenCount = 0
  for (const item of only(list, 'sheet')) {
    const state = item.getAttribute('state') ?? 'visible'
    const number = uint(item.getAttribute('sheetId'), 0xffffffff)
    const link = links.get(item.getAttributeNS(relNS, 'id') ?? '')
    const name = item.getAttribute('name')
    check(name && name.trim() && name.length <= 64 && !/[\p{Cc}\p{Cf}]|_x[0-9a-f]{4}_/iu.test(name), invalid)
    const normalized = name.trim().normalize('NFKC').toLowerCase()
    check(link?.type === relNS + '/worksheet' && number > 0 && !numbers.has(number) && !names.has(normalized), invalid)
    const path = lookup(link.target)
    check(/^xl\/worksheets\/[a-zA-Z0-9_.-]+\.xml$/.test(path) && !paths.has(path) && pkg.has(path) && content('/' + path) === types + 'worksheet+xml', invalid)
    names.add(normalized)
    numbers.add(number)
    paths.add(path)
    if (state === 'visible') sheets.push({ id: 's' + (sheets.length + 1), name, path })
    else {
      check(state === 'hidden' || state === 'veryHidden', invalid)
      hiddenCount++
    }
  }
  check(sheets.length, '没有可选的可见工作表。请另存需要的公开数据后重试。')
  return { sheets, hiddenCount, use1904, plainStrings, styles: resource('styles'), strings: resource('sharedStrings') }
}

export async function formats(pkg: Package, path?: string, signal?: AbortSignal): Promise<Format[]> {
  if (!path) return ['number']
  const root = await xml(pkg, path, 'styleSheet', signal)
  const custom = new Map<number, string>()
  const definitions = one(root, 'numFmts')
  for (const fmt of definitions ? counted(definitions, 'numFmt') : []) {
    const id = uint(fmt.getAttribute('numFmtId'), 65535)
    const code = fmt.getAttribute('formatCode')
    check(code && code.length <= 256 && !custom.has(id) && custom.size < 512, tooComplex)
    custom.set(id, code)
  }
  const xfs = one(root, 'cellXfs')
  check(xfs && xfs.childElementCount <= 2048, tooComplex)
  const bases = one(root, 'cellStyleXfs')
  const parents = bases ? counted(bases, 'xf') : []
  return counted(xfs, 'xf').map(xf => {
    const id = uint(xf.getAttribute('numFmtId') ?? '0', 65535)
    if (xf.hasAttribute('xfId')) {
      const index = uint(xf.getAttribute('xfId'), 65535)
      if (index >= parents.length && (parents.length || index !== 0)) return 'unsupported'
      const inherited = uint(parents[index]?.getAttribute('numFmtId') ?? '0', 65535)
      // Never silently turn an inherited percentage or date into a raw number.
      if (id !== inherited && !enabled(xf.getAttribute('applyNumberFormat') ?? (id ? 'true' : 'false'))) return 'unsupported'
    } else if (id && !enabled(xf.getAttribute('applyNumberFormat') ?? 'true')) return 'unsupported'
    return formatKind(id, custom.get(id))
  })
}
