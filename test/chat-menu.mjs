import {nxSelectOption} from './nexus-select.mjs'
// Exercise the same composer affordance on Home and the assistant page.
// Never set a hidden select through DOM APIs, since this would bypass UI state.
const trigger=page=>page.getByRole('button',{name:/^(更多办理方式|快捷操作)$/})
const scope=page=>page.getByLabel('选择资料来源',{exact:true})

export async function openChatMenu(page){
  const button=trigger(page)
  if(await button.getAttribute('aria-expanded')!=='true')await button.click()
}

export async function selectSource(page,value){
  await openChatMenu(page)
  const selector=scope(page)
  await nxSelectOption(selector,value)
  await selector.waitFor({state:'hidden'})
}

export async function currentSource(page){
  await openChatMenu(page)
  const value=await scope(page).getAttribute('data-value')
  await trigger(page).click()
  return value
}
