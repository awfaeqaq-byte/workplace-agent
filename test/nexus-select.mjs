export async function nxSelectOption(locator,choice){
  await locator.page().locator('.nx-select-closing').waitFor({state:'detached'})
  if(await locator.getAttribute('aria-expanded')!=='true')await locator.click()
  const options=locator.page().getByRole('option')
  const value=typeof choice==='string'?choice:choice?.label
  let option=value===undefined?options.nth(choice?.index??0):locator.page().locator('[role=option][data-value="'+String(value)+'"]')
  if(await option.count()===0&&value!==undefined)option=options.filter({hasText:value})
  if(await option.count()!==1)throw Error('找不到下拉选项 '+JSON.stringify(choice))
  await option.click()
  await new Promise(resolve=>setTimeout(resolve,150))
}
