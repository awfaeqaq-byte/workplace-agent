import type {ReviewEntry} from '../shared/today.ts'

// A link contains only an existing object ID and the exact check timestamp.
// Never put a job title, source path, query or review text in browser history.
export function reviewLink<T extends Pick<ReviewEntry,'area'|'id'|'at'>>(entry:T){
  const base=entry.area==='studio'?'#/studio?watch=':'#/live?job='
  return base+encodeURIComponent(entry.id)+'&checked='+Date.parse(entry.at)
}
export function checkedFromLink(){
  const token=new URLSearchParams(location.hash.split('?')[1]).get('checked')??''
  if(!/^\d{13}$/.test(token))return ''
  return new Date(Number(token)).toISOString()
}
