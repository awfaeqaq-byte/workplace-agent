import type {ServerResponse} from 'node:http'
import type {Context} from '../store.ts'
import {streamEvent} from './events.ts'

type Subscriber={context:Context;desktop:boolean;until:number}
type Event=NonNullable<ReturnType<typeof streamEvent>>|'ready'|'resync'|'meeting'
const message=(event:Event)=>'event: '+event+'\ndata: {}\n\n'

// No durable content is streamed. A slow reader can reconnect and query its
// current view rather than accumulate an unbounded queue of invalidations.
export class RuntimeStreams{
  private channels=new Map<ServerResponse,Subscriber>()

  attach(channel:ServerResponse,context:Context,desktop:boolean,until=Infinity){
    if(channel.destroyed||channel.writableEnded)return
    this.channels.set(channel,{context,desktop,until})
    channel.once('close',()=>this.channels.delete(channel))
    this.send(channel,'retry: 1800\n'+message('ready'))
  }

  private send(channel:ServerResponse,payload:string){
    if(channel.destroyed||channel.writableEnded){this.channels.delete(channel);return}
    if(!channel.write(payload)){
      this.channels.delete(channel)
      channel.destroy()
    }
  }

  private finish(channel:ServerResponse,event?:Event){
    this.channels.delete(channel)
    if(!channel.destroyed&&!channel.writableEnded)channel.end(event?message(event):'')
  }

  announce=(tenant:string,scope:string)=>{
    for(const [channel,s] of this.channels){
      if(s.context.tenant!==tenant)continue
      const event=streamEvent(s.context,tenant,scope,s.desktop)
      if(event==='identity'||!(s.until>Date.now()))this.finish(channel,'identity')
      else if(event)this.send(channel,message(event))
    }
  }

  // Room membership is local to this process and narrower than a team role.
  meetingChanged=(tenant:string,devices:ReadonlySet<string>)=>{
    for(const [channel,s] of this.channels){
      if(s.context.tenant!==tenant||!s.context.device||!devices.has(s.context.device))continue
      if(!(s.until>Date.now()))this.finish(channel,'identity')
      else this.send(channel,message('meeting'))
    }
  }

  heartbeat=()=>{
    for(const [channel,s] of this.channels){
      if(s.until>Date.now())this.send(channel,': connected\n\n')
      else this.finish(channel,'identity')
    }
  }

  // A revocation may have happened during a gap. Force re-authentication
  // before accepting another event. Clients keep their unsent drafts.
  resync=()=>{for(const [channel] of this.channels)this.finish(channel,'resync')}
  close(){for(const [channel] of this.channels)this.finish(channel)}
}
