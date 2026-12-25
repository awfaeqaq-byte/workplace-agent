// Use the cost sheet's own input handlers and keep the original J6 file intact.
(()=>{
  const value=new URLSearchParams(location.search).get('active')
  if(!value || !/^(?:[0-9]|[1-9][0-9]|100)$/.test(value))return
  const input=document.getElementById('active')
  if(!input||input.value===value)return
  if(value==='100'){
    const preset=document.querySelector('button[data-mode=busy]')
    if(preset){preset.click();return}
  }
  input.value=value
  input.dispatchEvent(new Event('input',{bubbles:true}))
})()
