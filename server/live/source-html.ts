import {Parser} from 'htmlparser2'
import type {Link,Page} from './sources.ts'

const ignore=new Set('script style noscript iframe svg canvas template form nav footer audio video'.split(' '))
const breaks=new Set('div p br article section header main aside h1 h2 h3 h4 h5 h6 li hr tr blockquote pre'.split(' '))
const peripheral=new Set('navigation banner contentinfo complementary search menubar'.split(' '))
const widget=/(?:^|\s)(?:breadcrumbs?|sidebar|site-(?:header|footer|nav)|navbar|related-(?:links|articles|posts)|recommended-(?:articles|posts)|skip-link)(?:\s|$)/i
const widgetLabel=/^(?:导航|面包屑|相关推荐|推荐阅读|相关阅读|猜你喜欢|related (?:posts|articles|links)|recommended reading)$/i
const notice=/(?:本|此|该|以下|上述|当前)(?:次)?(?:公告|通知|报价|价格|通告|政策|文件|版本|页面|原文|规则)(?:已经|已被|现已|正式|已)?(?:更正|作废|失效|撤销|撤回|废止|停用|撤下|取消|终止|无效)|\bthis (?:notice|price|offer|document|policy|page) (?:has been|was|is) (?:withdrawn|revoked|expired|retracted|superseded|invalid|corrected|cancelled)\b/i

function unreadable(title:string,body:string){
  const first=body.slice(0,320).split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
  const headings=[title.trim().slice(0,120),first[0]||'']
  const lead=body.slice(0,320).replace(/\s+/gu,' ').trim()
  if(headings.some(s=>/^(?:页面不存在|页面已失效|找不到页面|(?:404\s*)?(?:page )?not found)(?:$|[\s|·_:：—-])/i.test(s)))
    throw Error('站点提示页面不存在或已失效，请核对原文地址。')
  if(headings.some(s=>/^(?:just a moment\b|verify (?:that )?you are human|access denied\b|captcha\b|(?:安全验证|人机验证|访问验证|访问受限)(?:$|[-\s_·|]))/i.test(s))||
    /^(?:verify (?:that )?you are human|checking your browser|请完成(?:下方|以下)?(?:安全|人机)?验证|请(?:输入|填写)验证码|拖动滑块|访问过于频繁)/i.test(lead))
    throw Error('站点要求验证或限制访问，未取得可读正文。')
  if(/^(?:请(?:先)?登录(?:后|以|才能)|(?:please )?(?:log|sign) in to (?:continue|view|read|access))/i.test(lead)||
    headings.some(s=>/^(?:用户登录|登录|sign in|log in)(?:$|[-\s_·|])/i.test(s)))
    throw Error('站点要求登录，未取得可读正文。')
  if(!lead||body.length<=320&&first.length<=2&&/^(?:正在加载(?:中)?|加载中|loading|请稍候)[\s。.…!！]*$/i.test(first.at(-1)||'')||
    /^(?:you need to |please )?enable javascript to (?:continue|run|view)|^请(?:开启|启用)\s*javascript/i.test(lead))
    throw Error('页面未提供可读正文，可能需要脚本加载。请改用公开原文或订阅页。')
}

// Parse once. Text and candidate links use the same boundary, so a sidebar
// cannot fill the link budget or supply a topic match for an unrelated story.
// A standalone article can have corrections just outside it. Only an explicit
// main landmark narrows the whole document. Feed summaries are fragments.
export function html(raw:string,document=false):Page{
  const links:Link[]=[]
  const text:string[]=[]
  const outside:string[]=[]
  let depth=0,skip=0,main=0,hasMain=false
  let inTitle=false,title='',anchor:Link|undefined
  new Parser({
    onopentag(name,a){
      depth++
      if(skip)return
      const role=a.role?.trim().toLowerCase().split(/\s+/,1)[0]||''
      const landmark=document&&(name==='main'||role==='main')
      if(ignore.has(name)||a.hidden!==undefined||a['aria-hidden']?.trim().toLowerCase()==='true'||
        /display\s*:\s*none|visibility\s*:\s*hidden/i.test(a.style||'')||
        document&&!landmark&&role!=='alert'&&role!=='note'&&(name==='aside'||peripheral.has(role)||
          widget.test(a.class||'')||widget.test(a.id||'')||widgetLabel.test(a['aria-label']?.trim()||''))){
        skip=depth
        return
      }
      if(name==='title')inTitle=true
      if(landmark&&!main){
        if(a['aria-busy']?.trim().toLowerCase()==='true')throw Error('页面标明正文仍在加载，请改用公开原文或订阅页。')
        if(!hasMain){
          outside.push(text.join(''))
          text.length=0
          links.length=0
          anchor=undefined
          hasMain=true
        }
        outside.push('\n')
        main=depth
        text.push('\n')
      }
      if(hasMain&&!main)return
      if(name==='a'&&a.href&&links.length<180&&!a.href.trim().startsWith('#'))anchor={href:a.href,label:''}
      if(breaks.has(name))text.push('\n')
      if(name==='td'||name==='th')text.push('\t')
    },
    ontext(s){
      if(skip)return
      if(inTitle)title+=s
      else if(!hasMain||main){
        text.push(s)
        if(anchor)anchor.label+=s
      }else outside.push(s)
    },
    onclosetag(name){
      const closing=depth--
      if(skip){
        if(skip===closing)skip=0
        return
      }
      if(name==='title')inTitle=false
      if(hasMain&&!main)return
      if(name==='a'&&anchor){links.push(anchor);anchor=undefined}
      if(breaks.has(name))text.push('\n')
      if(main===closing){main=0;anchor=undefined}
    }
  }).end(raw)
  const body=text.join('').trim()
  if(document)unreadable(title,body)
  // Some publishers put a withdrawal warning in front of an archived story.
  // Do not certify the isolated story or turn that warning into a new fact.
  if(hasMain&&notice.test(outside.join('').replace(/\s+/gu,' ')))
    throw Error('正文外有更正或撤销提示，请核对完整原文。')
  return {title,body,links}
}
