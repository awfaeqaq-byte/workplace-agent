import assert from 'node:assert/strict'

// These workbench journeys do not enable notifications. Assert that polling
// never transmits drafts, takes a desktop lease or changes preferences.
export function emptyNotices(req){
  assert.equal(req.method(),'GET')
  assert.equal(req.postData(),null)
  assert.equal(new URL(req.url()).search,'')
  assert.ok(req.headers()['x-session-revision'])
  assert.equal(req.headers()['x-workspace-client'],undefined)
  const off={enabled:false,available:false}
  return {items:[],unread:0,quiet:false,version:'empty',channels:{mac:off,wecom:off}}
}
