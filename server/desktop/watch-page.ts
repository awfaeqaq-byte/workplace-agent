import {isWatchSuggestion} from '../../shared/desktop-choice.ts'
import {safeURL} from '../live/sources.ts'

// Called only after the model chose watch. A direct choice needs a reference
// to the visible page. A browser turn already observed the selected document.
// Drop known tracking parameters. Do not guess at site-specific parameters.
export function watchPage(observed:string):{suggestedUrl?:string}{
  try{
    // Removing a fragment used as a client-side route could point the
    // reminder at a different document. Ordinary article anchors are fine.
    if(/#[^#]*[/?=&]/.test(observed))return {}
    const url=safeURL(observed)
    for(const name of ['from','spm','spm_id_from'])url.searchParams.delete(name)
    return isWatchSuggestion(url.href)?{suggestedUrl:url.href}:{}
  }catch{return {}}
}
