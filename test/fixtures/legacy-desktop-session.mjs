// Only opt in for compatibility tests that exercise the pre-agent protocol.
// Keep the real session cookie, revision, workspace and pairing checks.
export async function useLegacyDesktopSession(ctx,root){
  await ctx.route(root+'/v1/session',async route=>{
    if(route.request().method()!=='GET')return route.fallback()
    const response=await route.fetch({maxRedirects:0})
    if(!response.ok())return route.fulfill({response})
    const session=await response.json()
    delete session.desktopAgent
    return route.fulfill({response,json:session})
  })
}
