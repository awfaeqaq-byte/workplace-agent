// Preserve an unambiguous field set. JSON.parse alone silently keeps the last duplicate.
// In a table even a lossy conversion to a safe integer (e.g. 1e-500 → 0) is unsafe.
// Node 24 exposes the original token in the reviver. Never use a rounded value as an ID or amount.
function exactInteger(_name:string,value:unknown,context?:{source?:string}){
  if(typeof value==='number'&&(!Number.isSafeInteger(value)||!/^-?(?:0|[1-9]\d*)$/.test(context?.source??'')))
    throw new SyntaxError('请将小数、指数和大整数写为十进制文本。')
  return value
}
export function parseRecord(text:string,options?:{integerTokensOnly?:boolean}):unknown {
  const value:unknown=JSON.parse(text,options?.integerTokensOnly?exactInteger:undefined)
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
