// Adapted from stablyai/orca@315b321db2af8bf26c64c1b16fc60ebf19a47392.
// Copyright (c) 2026 Lovecast Inc. MIT license (see LICENSE in this directory).
// src/main/browser/agent-browser/observation/agent-browser-snapshot-dom-fallback.ts
// src/main/orcad/browser-providers/chromium/external-chromium-snapshot-fallback.ts
// src/shared/text/surrogate-safe-text-slice.ts
// Preserve the upstream fallback selector allowlist, clipping and capture
// guard. The Playwright equivalent of targetId is a navigation generation.

const MAX_SELECTOR_CHARS = 200
const MAX_SELECTOR_SEGMENTS = 16
// Non-backtracking per-segment allowlist: safe inside a quoted CLI argument, never `--` or `$()`/backticks.
const SAFE_SELECTOR_SEGMENT =
  /^(?:#[a-zA-Z][a-zA-Z0-9_-]{0,40}|[a-zA-Z][a-zA-Z0-9_-]{0,40}(?:\.[a-zA-Z][a-zA-Z0-9_-]{0,40}|:nth-of-type\(\d{1,6}\))?)$/

export function isSafeSuggestedSelector(selector: string): boolean {
  if (!selector || selector.startsWith('--') || selector.length > MAX_SELECTOR_CHARS) {
    return false
  }
  const segments = selector.split(' > ')
  if (segments.length === 0 || segments.length > MAX_SELECTOR_SEGMENTS) {
    return false
  }
  return segments.every((segment) => SAFE_SELECTOR_SEGMENT.test(segment))
}

/** Cut to `limit` UTF-16 code units without splitting a trailing surrogate pair. */
export function sliceAtCodeUnitLimit(value: string, limit: number): string {
  if (limit <= 0) {
    return ''
  }
  if (value.length <= limit) {
    return value
  }
  const end = isHighSurrogate(value.charCodeAt(limit - 1)) ? limit - 1 : limit
  return value.slice(0, end)
}

export function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

const SHORT_CLIP_INPUT = 160

/** Collapse whitespace into single spaces up to `limit + 1` code units to bound output allocation on large inputs. */
export function collapsedPrefix(value: string, limit: number): string {
  if (value.length <= SHORT_CLIP_INPUT) {
    return value.replace(/\s+/g, ' ').trim()
  }
  let collapsed = ''
  let pendingSpace = false
  const whitespace = /\s+/y
  for (let index = 0; index < value.length;) {
    whitespace.lastIndex = index
    if (whitespace.test(value)) {
      index = whitespace.lastIndex
      pendingSpace = collapsed.length > 0
      continue
    }
    if (pendingSpace) {
      collapsed += ' '
      pendingSpace = false
      if (collapsed.length > limit) {
        return collapsed
      }
    }
    collapsed += value[index++]
    if (collapsed.length > limit) {
      return collapsed
    }
  }
  return collapsed
}

/** At most `limit` code units, cut at the last word break with "…" when it doesn't fit; a single
 *  word longer than the limit is cut inside it. Whitespace is folded so it reads as one line. */
export function clipAtWord(value: string, limit: number): string {
  const line = collapsedPrefix(value, limit)
  if (line.length <= limit) {
    return line
  }
  const room = sliceAtCodeUnitLimit(line, Math.max(limit - 1, 0))
  // The room ends on a word when a space follows it; else at its last break past half the room, as an
  // earlier one would leave too little.
  const lastSpace = line[room.length] === ' ' ? room.length : room.lastIndexOf(' ')
  const cut = lastSpace > room.length / 2 ? room.slice(0, lastSpace) : room
  // Escaped: the orcad server bundle must stay ASCII.
  return `${cut.trimEnd().replace(/[\s,;:\u2013\u2014-]+$/u, '')}\u2026`
}


type AgentBrowserTab = {tabId:object;targetId:number;url:string}
export function sameCapturedTab(
  before: AgentBrowserTab | undefined,
  after: AgentBrowserTab | undefined
): boolean {
  return Boolean(
    before &&
    after &&
    before.tabId === after.tabId &&
    before.targetId === after.targetId &&
    before.url === after.url
  )
}
