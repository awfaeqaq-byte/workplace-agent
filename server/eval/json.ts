/** JSON.parse keeps the last duplicate property. Detect lost fields before grading or trusting approval. */
export function parseRecord(text:string):unknown {
  const value:unknown=JSON.parse(text)
  let keys=0
  for(const match of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?/g)) if(match[0].endsWith(':')) keys++
  const pending=[value]
  while (pending.length) {
    const item=pending.pop()
    if(item && typeof item==='object'){
      const fields=Object.values(item)
      if(!Array.isArray(item)) keys-=fields.length
      for(const child of fields) if(child && typeof child==='object') pending.push(child)
    }
  }
  if(keys) throw new SyntaxError('重复的 JSON 字段')
  return value
}
