import { crc32, deflateRawSync } from 'node:zlib'

export type Part = {
  path: string; data: string; store?: boolean; trailer?: boolean; size?: number; crc?: number
}

// A fixture writer only. Make conventional ZIP records independently of the browser reader.
export function zip(parts: Part[], name = '设备.xlsx') {
  const local: Buffer[] = [], central: Buffer[] = []
  let offset = 0
  for (const part of parts) {
    const path = Buffer.from(part.path)
    const raw = Buffer.from(part.data)
    const packed = part.store ? raw : deflateRawSync(raw)
    const dir = Buffer.alloc(46)
    dir.writeUInt32LE(0x02014b50)
    dir.writeUInt16LE(20, 4)
    dir.writeUInt16LE(20, 6)
    dir.writeUInt16LE(0x800 | (part.trailer ? 8 : 0), 8)
    dir.writeUInt16LE(part.store ? 0 : 8, 10)
    dir.writeUInt32LE(part.crc ?? crc32(raw), 16)
    dir.writeUInt32LE(packed.length, 20)
    dir.writeUInt32LE(part.size ?? raw.length, 24)
    dir.writeUInt16LE(path.length, 28)
    dir.writeUInt32LE(offset, 42)
    central.push(dir, path)
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50)
    dir.copy(head, 4, 6, 32)
    const trailer = Buffer.alloc(part.trailer ? 16 : 0)
    if (part.trailer) {
      trailer.writeUInt32LE(0x08074b50)
      dir.copy(trailer, 4, 16, 28)
      head.fill(0, 14, 26)
    }
    local.push(head, path, packed, trailer)
    offset += head.length + path.length + packed.length + trailer.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(parts.length, 8)
  end.writeUInt16LE(parts.length, 10)
  end.writeUInt32LE(Buffer.concat(central).length, 12)
  end.writeUInt32LE(offset, 16)
  return new File([new Uint8Array(Buffer.concat([...local, ...central, end]))], name)
}

const root = 'http://schemas.openxmlformats.org/'
const office = root + 'officeDocument/2006/relationships'
const packageRel = root + 'package/2006/relationships'
const content = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
const ns = ' xmlns="' + root + 'spreadsheetml/2006/main" xmlns:r="' + office + '"'
const escape = (v: string) => v.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

export function inline(rows: string[][]) {
  return rows.map((row, i) => '<row r="' + (i+1) + '">' + row.map((cell, j) => {
    const col = (j >= 26 ? String.fromCharCode(64 + Math.floor(j/26)) : '') + String.fromCharCode(65 + j%26)
    return '<c r="' + col + (i+1) + '" t="inlineStr"><is><t>' + escape(cell) + '</t></is></c>'
  }).join('') + '</row>').join('')
}

export type Sheet = { name: string; body: string; state?: string; before?: string; after?: string; crc?: number }
export function workbookParts(sheets: Sheet[], options: { use1904?: boolean; strings?: string; style?: string } = {}): Part[] {
  const parts: Part[] = []
  const overrides: string[] = [], rels: string[] = []
  function add(path: string, kind: string, data: string, crc?: number) {
    parts.push({ path: 'xl/' + path, data, crc })
    const key = kind === 'sheet.main' ? '' : kind
    overrides.push('<Override PartName="/xl/' + path + '" ContentType="' + content + kind + '+xml"/>')
    if (key) rels.push('<Relationship Id="rId' + (rels.length+1) + '" Type="' + office + '/' + key + '" Target="' + path + '"/>')
  }
  const list = sheets.map(({ name, body, state, before, after, crc }, i) => {
    add('worksheets/sheet' + (i+1) + '.xml', 'worksheet', '<worksheet'+ns+'>' + (before ?? '') + '<sheetData>' + body + '</sheetData>' + (after ?? '') + '</worksheet>', crc)
    return '<sheet name="'+escape(name)+'" r:id="rId'+(i+1)+'" sheetId="'+(i+1)+'" state="'+(state ?? 'visible')+'"/>'
  }).join('')
  add('workbook.xml','sheet.main', '<workbook'+ns+'><workbookPr date1904="'+(options.use1904?'1':'0')+'"/><sheets>' + list + '</sheets></workbook>')
  if (options.style) add('styles.xml', 'styles', '<styleSheet'+ns+'>' + options.style + '</styleSheet>')
  if (options.strings) add('sharedStrings.xml', 'sharedStrings', '<sst'+ns+'>' + options.strings + '</sst>')
  parts.push({path:'_rels/.rels',data:'<Relationships xmlns="'+packageRel+'"><Relationship Type="'+office+'/officeDocument" Id="rId1" Target="xl/workbook.xml"/></Relationships>'})
  parts.push({path:'xl/_rels/workbook.xml.rels',data:'<Relationships xmlns="'+packageRel+'">' + rels.join('') + '</Relationships>'})
  parts.push({path:'[Content_Types].xml',data:'<Types xmlns="'+root+'package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' + overrides.join('') + '</Types>'})
  return parts
}
export function workbook(rows: string[][], name='设备巡检') {
  return zip(workbookParts([{name,body:inline(rows)}]))
}
