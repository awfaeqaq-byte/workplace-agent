import type {LiveRun} from './live.ts'

// A trial result has no job, operation, saved material or reusable authority.
export type Inspection=Pick<LiveRun,'at'|'discovery'|'metrics'|'summary'|'findings'|'warnings'>&{
  kind:'table'|'text'
}
