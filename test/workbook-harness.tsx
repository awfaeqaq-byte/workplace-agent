import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/base.css'
import '../src/shell.css'
import WorkbookImport from '../src/WorkbookImport.tsx'
export { openWorkbook } from '../src/workbook.ts'

function TestImport() {
  const [file, setFile] = useState<File>()
  const [draft, setDraft] = useState({ text: '', name: '' })
  return <>
    <input type="file" onChange={event => setFile(event.target.files?.[0])}/>
    {file && <WorkbookImport file={file} onClose={() => setFile(undefined)} onApply={(text, name) => {
      setDraft({ text, name })
      setFile(undefined)
    }}/>}
    <textarea aria-label="草稿" data-name={draft.name} readOnly value={draft.text}/>
  </>
}
createRoot(document.getElementById('root')!).render(<StrictMode><TestImport/></StrictMode>)
