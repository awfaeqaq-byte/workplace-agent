import {ArrowUpRight} from 'lucide-react'

export function ModuleArrow(){
  return <span className="nx-module-arrow" aria-hidden="true">
    <i className="nx-module-arrow-track"/>
    <span className="nx-module-arrow-blob"><ArrowUpRight size={14} strokeWidth={2.1}/></span>
  </span>
}
