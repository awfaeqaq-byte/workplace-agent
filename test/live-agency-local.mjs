// Use the same acceptance as a manually opened service, on a fresh local
// profile. Keep the default port and the user's real jobs entirely untouched.
import {withTestWorkbench} from './meeting-server.mjs'

await withTestWorkbench(async({root})=>{
  const previous=process.env.NEXUS_PORT
  process.env.NEXUS_PORT=new URL(root).port
  try{await import('./live-agency.mjs')}
  finally{
    if(previous===undefined)delete process.env.NEXUS_PORT
    else process.env.NEXUS_PORT=previous
  }
})
