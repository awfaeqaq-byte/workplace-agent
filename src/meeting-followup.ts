import type {meetingDraft} from '../shared/meeting-desk.ts'
import {meetingRequest} from './meeting-audio.ts'
import {workspaceOwner} from './workspace-intent.ts'

// Only the confirmed, selected evidence travels to the local service. The
// service stages a fingerprint. The next screen still controls registration.
export async function preparePrivateDuty(rev:number,draft:ReturnType<typeof meetingDraft>,signal:AbortSignal){
  const owner=workspaceOwner()
  const {notes}=await meetingRequest<{notes:string}>(rev,'meetings/followup',{
    confirmed:true,goal:draft.goal,notes:draft.notes
  },signal)
  signal.throwIfAborted()
  if(owner!==workspaceOwner()||typeof notes!=='string'||!notes.startsWith(draft.notes+'\n'))throw Error('请重新核对当前岗位和会议。')
  return {...draft,notes}
}
