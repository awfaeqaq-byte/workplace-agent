import { realpath } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

// Public instance ownership marker, separate from both shutdown and session tokens.
// The HTTP and database ports may change while the workspace remains the same.
export async function serviceOwner(profile) {
  const canonical=async path=>{
    const value=resolve(await realpath(path))
    return process.platform==='win32'?value.toLowerCase():value
  }
  const root=await canonical(fileURLToPath(new URL('../',import.meta.url)))
  return createHash('sha256').update(JSON.stringify(['nexus-local',root,await canonical(profile)])).digest('hex')
}
