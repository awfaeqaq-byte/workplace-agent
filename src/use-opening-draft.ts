import {useLayoutEffect,useState} from 'react'
import type {pendingDraft} from './workspace-intent.ts'

// A lazy route may be rendered and discarded before it mounts. Acknowledge the
// exact delivery only on commit, so retries and duplicate effects are safe.
export function useOpeningDraft<T>(source:ReturnType<typeof pendingDraft<T>>){
  const [delivery]=useState(source.peek)
  useLayoutEffect(()=>{
    if(delivery)source.consume(delivery)
  },[source,delivery])
  return delivery?.value
}
