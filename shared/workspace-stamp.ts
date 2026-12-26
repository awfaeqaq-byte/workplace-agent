// Session labels are public to the authenticated UI and are never credentials.
// A matching label supplements the cookie and revision, never replaces either.
export function workspaceStamp(data:{device?:string;localScope?:string;actor:string;rev:number}){
  const scope=data.device?'team.'+data.device:data.localScope?'local.'+data.localScope:''
  return scope?scope+'.'+data.actor+'.'+data.rev:''
}
