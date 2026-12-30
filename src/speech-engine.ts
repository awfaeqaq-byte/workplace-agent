export type Speech={
  lang:string;continuous:boolean;interimResults:boolean;start:()=>void;abort:()=>void
  onresult:(e:{resultIndex:number;results:ArrayLike<{isFinal:boolean;0:{transcript:string}}>})=>void
  onerror:(e:{error:string})=>void; onend:()=>void
}
type Recognizer=new()=>Speech
export function speechEngine(){
  const w=window as Window&{SpeechRecognition?:Recognizer;webkitSpeechRecognition?:Recognizer}
  return w.SpeechRecognition??w.webkitSpeechRecognition
}
