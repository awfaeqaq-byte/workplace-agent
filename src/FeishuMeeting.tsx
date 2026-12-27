import {useEffect,useLayoutEffect,useState} from 'react'
import {feishuNumber,type FeishuJoin,type FeishuSetup,type FeishuState} from '../shared/feishu-meeting.ts'
import {meetingRequest} from './meeting-audio.ts'
import {PairLocal} from './PairLocal.tsx'
import './feishu-meeting.css'

type FormProps={sessionRev:number;url?:string;disabled:boolean;change:(value?:FeishuJoin)=>void}
export function FeishuForm({sessionRev,url,disabled,change}:FormProps){
  const [setup,setSetup]=useState<FeishuSetup>()
  const [attempt,retry]=useState(0)
  const [mode,select]=useState<FeishuJoin['mode']>('bot')
  const [target,setTarget]=useState(()=>feishuNumber(url??''))
  const [appId,setId]=useState('')
  const [appSecret,setSecret]=useState('')
  const [access,setAccess]=useState('')
  const meetingNo=feishuNumber(target)
  useEffect(()=>{
    const controller=new AbortController()
    meetingRequest<FeishuSetup>(sessionRev,'chat/meeting-feishu',undefined,controller.signal)
      .then(res=>{if(!controller.signal.aborted)setSetup(res)})
      .catch(()=>{if(!controller.signal.aborted)setSetup({available:false,configured:false})})
    return ()=>controller.abort()
  },[sessionRev,attempt])
  useLayoutEffect(()=>{
    const app=setup?.configured?undefined:{appId:appId.trim(),appSecret:appSecret.trim()}
    if(!setup?.available||!meetingNo||app&&(!/^cli_[\w-]{5,80}$/.test(app.appId)||!/^\S{8,256}$/.test(app.appSecret))||
      mode==='follow'&&!/^\S{10,4096}$/.test(access.trim())||mode==='bot'&&!/^\S{0,128}$/.test(access.trim())){change();return}
    change({mode,meetingNo,app,...mode==='bot'?{password:access.trim()||undefined}:{userAccessToken:access.trim()}})
  },[setup,meetingNo,mode,appId,appSecret,access,change])
  if(!setup)return <small role="status">正在检查本机飞书接入…</small>
  if(!setup.available)return <div className="mc-missing">
    <span>飞书参会需要已配对的本机工作区。</span><PairLocal/>
    <button type="button" className="text-button" onClick={()=>{setSetup(undefined);retry(n=>n+1)}}>重新检查</button>
  </div>
  return <fieldset className="fs-join" disabled={disabled}>
    <legend>接入飞书会议</legend>
    <div className="fs-choices">
      <button type="button" aria-pressed={mode==='bot'} onClick={()=>{if(mode!=='bot'){select('bot');setAccess('')}}}>
        机器人入会<small>管家出现在参会名单，你可离线</small>
      </button>
      <button type="button" aria-pressed={mode==='follow'} onClick={()=>{if(mode!=='follow'){select('follow');setAccess('')}}}>
        跟随本人<small>你需在会中，管家不单独入会</small>
      </button>
    </div>
    <div className="fs-fields">
      <label>飞书会议号或链接
        <input autoComplete="off" value={target} maxLength={2048} placeholder="123 456 789" onChange={e=>setTarget(e.target.value)}/>
        {!!target&&!meetingNo&&<small role="alert">请填写九位会议号，或含会议号的飞书链接。</small>}
      </label>
      <label>{mode==='bot'?'入会密码（可选）':'本人 User Access Token'}
        <input key={mode} autoComplete="off" type="password" value={access} maxLength={mode==='bot'?128:4096}
          placeholder={mode==='bot'?'无密码可留空':'仅用于本次跟随'} onChange={e=>setAccess(e.target.value)}/>
      </label>
      {!setup.configured&&<>
        <label>飞书 App ID<input value={appId} maxLength={84} autoComplete="off" placeholder="cli_…" onChange={e=>setId(e.target.value)}/></label>
        <label>飞书 App Secret<input type="password" value={appSecret} maxLength={256} autoComplete="off" placeholder="只用于本次连接" onChange={e=>setSecret(e.target.value)}/></label>
      </>}
    </div>
    <small>{setup.configured?'本机已配置飞书应用。':''}只接收本场转写和发言人信息。请先告知参会者并取得同意。关闭页面后仍会接收，直到离会、撤销或授权到期。</small>
    <details>
      <summary>飞书应用怎么配置？</summary>
      <p>{mode==='bot'?'在飞书开放平台创建应用，启用机器人和长连接，申请 vc:meeting.bot.join:write 权限，订阅 vc.bot.meeting_activity_v1 和 vc.bot.meeting_ended_v1，发布版本。若入会权限未开放，可改用「跟随本人」。':
        '给自建应用申请用户身份的 vc:meeting.meetingevent:read 权限并发布。用本人 OAuth 授权取得短期用户令牌，过期后需重新授权。跟随只读取指定会议。'}</p>
      <p>请主持人开启 AI 总结、允许智能体加入会议，并确认字幕或转写可用。应用密钥仅限本人管理的应用，请勿粘贴到聊天框。</p>
      <a className="text-button" href="https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/vc-v1/bot/user-guide/agent-meeting-user-guide" target="_blank" rel="noopener noreferrer">飞书官方接入指南 ↗</a>
    </details>
  </fieldset>
}

const status={connecting:'正在连接飞书…',joined:'管家已加入飞书会议',following:'正在跟随本人参会',ended:'飞书会议已断开',failed:'飞书接入已停止'}
export function FeishuProgress({connection,received}:{connection:FeishuState;received:boolean}){
  const {state,detail,skipped}=connection
  return <div className="fs-progress" role="status">
    <strong>{status[state]}</strong>
    {detail&&<p>{detail}{connection.checkRoster&&!detail.includes('参会名单')?' 请在飞书检查参会名单。':''}</p>}
    {state==='ended'||state==='failed'?<small>可结束本场，核对已收到的转写。</small>:
      state!=='connecting'&&<small>{received?'发言人以飞书显示名为准，同一麦克风上的多人可能无法区分。':'等待实时字幕。若持续没有内容，请检查转写开关和应用事件订阅。'}关闭页面不会停止接收。</small>}
    {skipped>0&&<small>已跳过 {skipped} 条包含访问凭据或超出长度限制的字幕。</small>}
  </div>
}
