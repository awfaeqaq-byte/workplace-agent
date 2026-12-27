// Parse subtitle containers before looking for commitments. A cue ID, a
// clock, a formatting instruction or a comment can look exactly like speech.
// Keep track of the original line for raw VTT/SRT callers. File previews
// materialize one labelled utterance per line before the user confirms it.
export type SubtitleLine={line:number;time:string;speaker:string;text:string}
export type SubtitleReview={
  format:'WebVTT'|'SRT';cues:number;metadata:number;overlaps:number;duplicates:number;extended:number
  gaps:number[];invalid:number[];uncertain:number[];lines:SubtitleLine[]
}
type Span=SubtitleLine&{cue:number;start:number;end:number}
const namedEntity:Record<string,string>={amp:'&',lt:'<',gt:'>',nbsp:' ',lrm:'',rlm:'',quot:'"',apos:"'"}
function decode(value:string){
  return value.replace(/&(amp|lt|gt|nbsp|lrm|rlm|quot|apos|#\d{1,7}|#x[a-fA-F0-9]{1,6});/g,(all,key:string)=>{
    if(key[0]!=='#')return namedEntity[key]
    const point=key[1]==='x'?Number.parseInt(key.slice(2),16):Number(key.slice(1))
    if(point<32||point===127||point>=0xd800&&point<=0xdfff||point>0x10ffff||point===0x2028||point===0x2029)return all
    return String.fromCodePoint(point)
  })
}
const person=/^[\p{L}\p{M}\d ._·&()（）'’,-]{1,64}$/u
const special=/^(责任人|负责人|待办|任务|行动项|注意|结论|更正|决定|截止时间|时间|日期|发言时间|会议日期|会议时间|序号|编号|时间轴|https?|mailto)$/i
function named(name:string){
  return person.test(name)&&/\p{L}/u.test(name)&&!special.test(name)&&!/[.。]$/.test(name)
}
// Accept international display names in time-coded transcripts only. Plain
// prose retains its stricter speaker grammar in meeting-desk.ts.
export function subtitleLabel(text:string){
  const pending=/^(发言人待核（[^:：\r\n]{1,64}）)：\s*/u.exec(text)
  if(pending)return {name:pending[1],body:text.slice(pending[0].length)}
  const label=/^([^:：\r\n]{1,64})[:：]\s*/u.exec(text)
  if(!label)return
  const name=label[1].trim()
  if(!named(name)||/\d$/.test(name)&&!/^(?:发言人|说话人|Speaker)\s*\d+$/i.test(name))return
  return {name,body:text.slice(label[0].length)}
}
const timestamp=/^(?:(\d{1,2}):)?([0-5]\d):([0-5]\d)(?:[.,](\d{1,3}))?$/
function clock(token:string){
  const match=timestamp.exec(token)
  if(!match)return
  const [,hours,minutes,seconds,fraction='']=match
  return {ms:((Number(hours??0)*60+Number(minutes))*60+Number(seconds))*1000+Number(fraction.padEnd(3,'0')),
    time:token.split(/[.,]/,1)[0]}
}
const cueLine=/^([\d:.,]{5,12})\s*-->\s*([\d:.,]{5,12})(?:[ \t]+(.*))?$/
const cueSetting=/^(?:align|line|size|position|vertical|region|X[12]|Y[12]):\S+$/
const dash=/^[-–—](?:\s+|(?=\p{L}))/u
const end=/[。！？!?；;.]$/
function readCue(lines:string[],from:number,to:number,report:SubtitleReview){
  const rows:Omit<SubtitleLine,'time'>[]=[]
  const body:string[]=[]
  let speaker='',voice='',line=0
  const flush=()=>{
    if(body.length)rows.push({line,speaker,text:body.join('')})
    body.length=0;line=0
  }
  for(let i=from;i<to;i++){
    const source=lines[i].trim().replace(/<\/?(?:i|b|u|ruby|rt|c|lang|font)(?:\.[^\s<>]+)?(?:[ \t]+[^<>]*)?>|<(?:\d{2}:)?\d\d:\d\d\.\d{3}>/gi,'')
    if(/^(?:NOTE(?:[ \t]|$)|STYLE$|REGION$|WEBVTT(?:[ \t]|$))/.test(source)){report.invalid.push(i+1);break}
    const chunks=source.split(/(<\/?v(?:\.[^\s<>]+)?(?:[ \t]+[^<>]*)?>|<br\s*\/?>)/i)
    for(const [part,chunk] of chunks.entries()){
      if(part%2){
        if(/^<br/i.test(chunk))continue
        flush()
        voice=speaker=''
        if(/^<\/v/i.test(chunk))continue
        const label=chunk.match(/^<v(?:\.[^\s<>]+)?[ \t]+([^<>]+)>$/i)
        const name=decode(label?.[1]??'').trim()
        if(!named(name)){report.invalid.push(i+1);continue}
        voice=speaker=name
        continue
      }
      if(/<\/?v(?:[ \t.]|$)/i.test(chunk)){report.invalid.push(i+1);continue}
      let text=decode(chunk).trim()
      if(!text)continue
      const turn=dash.test(text)
      if(turn)text=text.replace(dash,'')
      const label=subtitleLabel(text)
      if(label){
        // Contradictory explicit labels need a human decision. A voice
        // annotation cannot silently inherit someone else's promise.
        if(voice&&voice!==label.name)report.invalid.push(i+1)
        flush()
        speaker=label.name
        text=label.body
      }else if(!voice&&(turn||end.test(body.at(-1)??''))){
        flush()
        speaker=''
      }
      if(!text)continue
      if(!body.length)line=i+1
      else if(/[a-zA-Z0-9]$/.test(body.at(-1)!)&&/^[a-zA-Z0-9]/.test(text))body.push(' ')
      body.push(text)
    }
  }
  flush()
  return rows
}

export function parseSubtitles(raw:string,extension=''):SubtitleReview|undefined{
  const ext=extension.toLowerCase()
  const header=/^\s*WEBVTT(?:[ \t\r\n]|$)/i.test(raw)
  const timed=raw.includes('-->')&&/^[ \t]*(?:\d{1,2}:)?\d\d:\d\d[.,]\d{1,3}[ \t]*-->/m.test(raw)
  if(!header&&!timed&&ext!=='srt'&&ext!=='vtt')return
  const report:SubtitleReview={format:header||ext==='vtt'?'WebVTT':'SRT',cues:0,metadata:0,overlaps:0,duplicates:0,
    extended:0,gaps:[],invalid:[],uncertain:[],lines:[]}
  const lines=raw.replace(/^\uFEFF/,'').split(/\r\n?|\n/)
  const recent=new Map<string,Span>()
  let latestEnd=0,lastStart=-1,lastNumber:number|undefined
  function add(row:Span){
    const name=row.speaker
    const previous=recent.get(name)
    if(previous&&previous.cue!==row.cue&&row.start<previous.end){
      if(name&&previous.text===row.text){
        previous.end=Math.max(previous.end,row.end)
        report.duplicates++
        return
      }
      // Rolling captions often replace an *unfinished* prefix. No fuzzy
      // matching, no stitching across speakers and no inferring the owner
      // of an anonymous cue from its neighbour.
      if(row.speaker&&row.text.startsWith(previous.text)&&!end.test(previous.text)&&previous.text.length>=4){
        previous.text=row.text
        previous.end=Math.max(previous.end,row.end)
        report.extended++
        return
      }
      if(row.speaker){
        const pending='发言人待核（'+row.speaker+'）'
        previous.speaker=row.speaker=pending
        // A long first caption may still overlap a third cue after a
        // shorter second one has ended. Retain the whole conflict window.
        row.end=Math.max(previous.end,row.end)
        report.uncertain.push(row.line)
      }
    }
    report.lines.push(row)
    recent.set(name,row)
  }
  for(let i=0;i<lines.length;){
    if(!lines[i].trim()){i++;continue}
    const first=i
    while(i<lines.length&&lines[i].trim())i++
    const top=lines[first].trim()
    const isHeader=/^WEBVTT(?:[ \t]|$)/i.test(top)
    if(/^(?:NOTE(?:[ \t]|$)|STYLE$|REGION$)/.test(top)){
      // A missing blank separator could otherwise swallow the following
      // cue. Do not convert a comment to speech or silently discard a cue.
      for(let j=first+1;j<i;j++)if(cueLine.test(lines[j].trim()))report.invalid.push(j+1)
      report.metadata++
      continue
    }
    const stamps:number[]=[]
    for(let j=first;j<i;j++)if(lines[j].includes('-->'))stamps.push(j)
    if(!stamps.length){
      if(isHeader)report.metadata++
      else report.invalid.push(first+1)
      continue
    }
    if(!isHeader&&stamps[0]>first+1)report.invalid.push(first+1)
    for(const [number,pos] of stamps.entries()){
      const interval=cueLine.exec(lines[pos].trim())
      const start=interval&&clock(interval[1]),stop=interval&&clock(interval[2])
      if(!start||!stop||stop.ms<=start.ms||start.ms<lastStart||
        interval[3]?.split(/[ \t]+/).some(token=>!cueSetting.test(token))){report.invalid.push(pos+1);continue}
      const index=pos>first?lines[pos-1].trim():''
      if(/^\d{1,9}$/.test(index)){
        if(lastNumber!==undefined&&Number(index)!==lastNumber+1)report.gaps.push(pos)
        lastNumber=Number(index)
      }
      // Recover a missing SRT separator only for a distinct numeric ID.
      // A date or an arbitrary cue ID must not become the preceding quote.
      let next=stamps[number+1]??i
      if(next<i){
        if(next>pos+2&&/^\d{1,9}$/.test(lines[next-1].trim()))next--
        else report.invalid.push(next+1)
      }
      const rows=readCue(lines,pos+1,next,report)
      if(!rows.length){report.invalid.push(pos+1);continue}
      if(start.ms<latestEnd)report.overlaps++
      latestEnd=Math.max(latestEnd,stop.ms)
      lastStart=start.ms
      report.cues++
      for(const row of rows)add({...row,time:start.time,start:start.ms,end:stop.ms,cue:report.cues})
    }
  }
  for(const row of report.lines){
    if(row.speaker&&(!subtitleLabel(row.speaker+'：')||
      /^(?:unknown(?: speaker)?|unidentified(?: speaker)?|anonymous|guest|participant|来宾|访客|未识别|未标注)(?:[ _-]*\d+)?$/i.test(row.speaker))){
      row.speaker='发言人待核（'+row.speaker+'）'
    }
  }
  if(!report.cues&&!report.invalid.length)report.invalid.push(1)
  return report
}

export function subtitleTranscript(review:SubtitleReview){
  if(review.invalid.length)return ''
  return review.lines.map(row=>'['+row.time+'] '+(row.speaker?row.speaker+'：':'')+row.text).join('\n')
}
