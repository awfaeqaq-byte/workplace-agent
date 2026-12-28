import {randomUUID} from 'node:crypto'
import type {JSHandle} from 'playwright'
import type {HumanInput} from '../../shared/workspace.ts'

// Stays in Chromium. No field value, DOM text or element reference crosses
// into an HTTP response. A change elsewhere (a clock, spinner, live score)
// must not invalidate an unrelated click.
export function inspectFrameTargets(){
  const selector='a[href],button,input,select,textarea,label,iframe,summary,[onclick],[contenteditable],[role="button"],[role="link"],[role="menuitem"],[role="checkbox"],[role="tab"]'
  const identity=(el:Element)=>{
    const row=el.closest('tr,[role="row"],li,[role="listitem"],[data-key],[data-id]')
    const text=(node:Element|null)=>{
      if(!node)return ''
      const walk=document.createTreeWalker(node,NodeFilter.SHOW_TEXT)
      let result=''
      for(let i=0;i<32&&result.length<200;i++){
        const part=walk.nextNode()
        if(!part)break
        if(!part.parentElement?.closest('input,textarea,select,script,style,time,[role="timer"],[contenteditable],[hidden],[aria-hidden="true"]'))
          result+=part.nodeValue?.trim().slice(0,100)
      }
      return result
    }
    const labels=(el as HTMLInputElement).labels
    const external=el.getAttribute('aria-labelledby')?.split(/\s+/).slice(0,4).map(id=>text(document.getElementById(id)))
    return JSON.stringify([el.localName,...['id','name','href','src','role','type','for','title','aria-label','aria-labelledby',
      'disabled','aria-disabled','formaction','data-key','data-id'].map(k=>el.getAttribute(k)?.slice(0,512)),
      text(el),external,Array.from({length:Math.min(4,labels?.length??0)},(_,i)=>text(labels![i])),
      row?.id,row?.getAttribute('data-key'),row?.getAttribute('data-id'),text(row)])
  }
  const records=new WeakMap<Element,{box:DOMRect;key:string}>()
  const boxes:DOMRect[]=[]
  const targets=document.querySelectorAll(selector)
  let i=0
  for(;i<targets.length&&i<1600&&boxes.length<200;i++){
    const el=targets[i],box=el.getBoundingClientRect()
    if(!box.width||!box.height||box.right<=0||box.bottom<=0||box.left>=innerWidth||box.top>=innerHeight||
      !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})||getComputedStyle(el).pointerEvents==='none')continue
    records.set(el,{box,key:identity(el)})
    boxes.push(box)
  }
  const limited=i<targets.length
  return ({x,y}:{x:number;y:number})=>{
    const contains=(box:DOMRect)=>x>=box.left&&x<box.right&&y>=box.top&&y<box.bottom
    const target=document.elementFromPoint(x,y)?.closest(selector)
    const prior=target&&records.get(target)
    if(prior&&target)return contains(prior.box)&&identity(target)===prior.key
    // Custom canvases and dense pages retain document-level protection.
    // Never follow an old control into blank space or a replacement.
    return (!target||limited)&&!boxes.some(contains)
  }
}
type HitTest=JSHandle<ReturnType<typeof inspectFrameTargets>>
type Tabs=(symbol|undefined)[]

export class ViewedFrames{
  private serial=0
  private version=randomUUID()
  private document?:symbol
  private codes=new WeakMap<Buffer,string>()
  private recent=new Map<string,{hit:HitTest;tabs:Tabs}>()

  code(image:Buffer){return this.codes.get(image)}
  clear(){
    this.version=randomUUID()
    this.serial=0
    this.document=undefined
    for(const {hit} of this.recent.values())void hit.dispose().catch(()=>{})
    this.recent.clear()
  }
  remember(image:Buffer,document:symbol,tabs:Tabs,hit:HitTest){
    if(document!==this.document){this.clear();this.document=document}
    const code=this.version+'.'+(++this.serial)
    this.codes.set(image,code)
    this.recent.set(code,{hit,tabs})
    // Keep a short history for slow frames and in-progress drags. A new
    // screenshot does not by itself invalidate the one still being drawn.
    if(this.recent.size>24){
      const oldest=this.recent.keys().next().value!
      void this.recent.get(oldest)!.hit.dispose().catch(()=>{})
      this.recent.delete(oldest)
    }
  }
  async accepts(code:string,input:HumanInput,document:symbol|undefined,tabs:Tabs){
    if(!document||document!==this.document||!code.startsWith(this.version+'.')||
      Number(code.slice(this.version.length+1))>this.serial)return false
    const prior=this.recent.get(code)
    if(input.type==='tab'||input.type==='closeTab')
      return !!prior&&input.index<prior.tabs.length&&prior.tabs[input.index]===tabs[input.index]
    // Typing a long draft can span many frames in the same document.
    if(input.type!=='click'&&input.type!=='drag')return true
    if(!prior)return false
    const points=[{x:input.x,y:input.y}]
    if(input.type==='drag')points.push({x:input.toX,y:input.toY})
    return prior.hit.evaluate((test,points)=>points.every(point=>test(point)),points)
  }
}
