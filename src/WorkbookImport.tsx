import { useEffect, useId, useState } from 'react'
import { FileSpreadsheet, LockKeyhole, TriangleAlert } from 'lucide-react'
import { Overlay } from './ui.tsx'
import { openWorkbook, type Workbook, type SheetPreview } from './workbook.ts'
import {NexusSelect,NexusOption} from './NexusSelect.tsx'

import './workbook.css'

type Props = { file: File; onApply: (csv: string, sheetName: string) => void; onClose: () => void }
type Selection = { id: string; preview?: SheetPreview; error?: string }
const message = (err: unknown) => err instanceof Error && err.message ? err.message : '读取失败，请另存为普通 .xlsx 或 CSV 后重试。'

function Notice({ text }: { text: string }) {
  return <p className="wb-alert" role="alert"><TriangleAlert size={17} aria-hidden/>{text}</p>
}

function Preview({ preview }: { preview: SheetPreview }) {
  const { rows, blanks, skipped } = preview
  const count = rows.length - 1
  return <>
    <div className="wb-stats" role="status">
      <strong>{count} 行数据 · {rows[0].length} 列</strong>
      <span>{count > 5 ? '预览前 5 行' : '已显示全部行'} · 可左右滑动</span>
    </div>
    <div className="wb-preview" tabIndex={0} role="region" aria-label="工作表预览，横向滚动查看更多列">
      <table>
        <thead><tr>{rows[0].map((s, i) => <th scope="col" key={i}>{s}</th>)}</tr></thead>
        <tbody>{rows.slice(1, 6).map((row, r) =>
          <tr key={r}>{row.map((cell, i) => <td key={i}>{cell || <span className="wb-blank" aria-label="空白">空</span>}</td>)}</tr>
        )}</tbody>
      </table>
    </div>
    <p className="wb-meta">
      {blanks > 0 && '保留 ' + blanks + ' 个空白单元格，不补零。'}
      {skipped > 0 && '已略过 ' + skipped + ' 个全空行。'}
      数字取实际值，日期统一为年-月-日。请核对单位和列名。
    </p>
  </>
}

function Picker({ book, onApply, onClose }: Omit<Props, 'file'> & { book: Workbook }) {
  const [selection, setSelection] = useState<Selection>({ id: '' })
  const { id, preview, error } = selection
  const selected = book.sheets.find(sheet => sheet.id === id)
  const selectId = useId()
  useEffect(() => {
    if (!id) return
    const controller = new AbortController()
    book.readSheet(id, controller.signal).then(
      data => { if (!controller.signal.aborted) setSelection(current => current.id === id ? { id, preview: data } : current) },
      cause => { if (!controller.signal.aborted) setSelection(current => current.id === id ? { id, error: message(cause) } : current) }
    )
    return () => controller.abort()
  }, [book, id])
  return <>
    <div className="wb-choose">
      <label htmlFor={selectId}>工作表</label>
      <NexusSelect value={id} id={selectId} onChange={event => setSelection({ id: event.target.value })}>
        <NexusOption value="">选择要导入的工作表</NexusOption>
        {book.sheets.map(sheet => <NexusOption key={sheet.id} value={sheet.id}>{sheet.name}</NexusOption>)}
      </NexusSelect>
    </div>
    {!!book.hiddenCount && <p className="wb-meta">另有 {book.hiddenCount} 张隐藏工作表，未读取。</p>}
    {error ? <Notice text={error}/> : preview ? <Preview preview={preview}/> : id
      ? <p role="status">正在本地读取所选表…</p>
      : <p className="wb-meta">请选择一张明细表，首行为列名。最多 1000 行（含表头）、60 列、30000 字符。公式请先粘贴为值。</p>}
    <div className="wb-actions">
      <p>仅将所选表转入可编辑草稿，导入后仍需你确认。</p>
      <div className="actions-row end">
        <button type="button" className="btn" onClick={onClose}>取消</button>
        <button type="button" className="btn primary" disabled={!selected || !preview}
          onClick={() => { if (selected && preview) onApply(preview.csv, selected.name) }}>导入草稿</button>
      </div>
    </div>
  </>
}

export function WorkbookImport({ file, onApply, onClose }: Props) {
  const [opened, setOpened] = useState<{file: File; book?: Workbook; error?: string}>()
  // The file object, not the name or timestamp, identifies a selection.
  const current = opened?.file === file ? opened : undefined
  useEffect(() => {
    const controller = new AbortController()
    openWorkbook(file, controller.signal).then(
      book => { if (!controller.signal.aborted) setOpened({ file, book }) },
      cause => { if (!controller.signal.aborted) setOpened({ file, error: message(cause) }) }
    )
    return () => controller.abort()
  }, [file])
  return <Overlay title="选择工作表" sub="EXCEL · 只读导入" close={onClose} wide>
    <div className="wb-import">
      <div className="wb-file">
        <FileSpreadsheet size={20} aria-hidden/><strong>{file.name}</strong>
        <span><LockKeyhole size={13} aria-hidden/>本机预览，不上传工作簿</span>
      </div>
      {current?.book ? <Picker book={current.book} onApply={onApply} onClose={onClose}/> : current?.error
        ? <><Notice text={current.error}/><div className="actions-row end"><button type="button" className="btn" onClick={onClose}>返回</button></div></>
        : <p role="status">正在检查工作簿…</p>}
    </div>
  </Overlay>
}
export default WorkbookImport
