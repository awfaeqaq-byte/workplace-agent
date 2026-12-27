import {sensitive} from '../chat/content.ts'

const status={
  unavailable:'未获辅助功能权限，仅转写声音。可在 Mac「隐私与安全性 → 辅助功能」中允许 Nexus 应用听会。',
  hidden:'未找到「正在讲话」，仅转写声音。请在腾讯会议常规设置中勾选「显示当前说话者」，并展开会议窗口。',
  ready:'正在按「正在讲话」匹配发言人。换人或姓名不明确时留空。'
}

// The private helper pipe carries sample positions on the PCM clock. It may
// deliver a batch before the corresponding audio or well before ASR finishes.
export class TencentSpeakers {
  private history:{at:number;name?:string}[]=[]
  private state?:keyof typeof status
  clear(){this.history=[]}
  private update(next:keyof typeof status){
    if(this.state===next)return
    this.state=next
    return status[next]
  }
  read(code:string){
    if(code==='speaker-unavailable'||code==='speaker-hidden'){
      this.clear()
      return this.update(code==='speaker-unavailable'?'unavailable':'hidden')
    }
    if(!code.startsWith('speaker:'))return
    const row=/^speaker:(\d{1,8}):([A-Za-z0-9+/]{0,128}={0,2})$/.exec(code)
    if(!row||Number(row[1])<=(this.history.at(-1)?.at??-1)){this.clear();return}
    const at=Number(row[1])
    const name=Buffer.from(row[2],'base64').toString('utf8')
    // Never turn a list, placeholder or pasted command into a speaker label.
    const single=/^[\p{L}\p{N} ._·-]{1,20}$/u.test(name)&&/\p{L}/u.test(name)&&name===name.trim()&&
      !/(?:^无$|^未知$|^无人讲话$|^多人$|^正在讲话$|等\s*\d*\s*人$|\s(?:和|与|and)\s|\.{2})/i.test(name)&&!sensitive(name)
    this.history.push({at,name:single?name:undefined})
    // Longest utterance is 14.5s. Keep bounded headroom for pipe skew.
    while(this.history.length>96||this.history[0].at<at-18000)this.history.shift()
    return this.update('ready')
  }
  match(from:number,until:number){
    const hits=this.history.filter(row=>row.at>=from&&row.at<until)
    const first=hits[0],last=hits.at(-1)
    if(!first?.name||!last||last.at-first.at<150||first.at-from>350||until-last.at>400)return
    if(hits.some((row,i)=>row.name!==first.name||(i>0&&row.at-hits[i-1].at>450)))return
    return first.name
  }
}
