// Vendored/adapted for Nexus from stablyai/orca@315b321db2af8bf26c64c1b16fc60ebf19a47392.
// MIT licensed. See LICENSE in this directory and docs/reuse.md for changes.
const SECRET_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[baprse]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g
]
const CREDENTIAL_URL_PATTERN = /\b[A-Za-z0-9._%+-]+:[A-Za-z0-9._%+-]+@(?=[^/\s]+)/g

export function containsSecretLike(value: string): boolean {
  return [...SECRET_PATTERNS, CREDENTIAL_URL_PATTERN].some((pattern) =>
    new RegExp(pattern.source, pattern.flags.replace('g', '')).test(value)
  )
}

export const SUGGESTION_LIMITS = {
  title: 80,
  why: 400,
  ask: 2000,
  /** Per look. */
  perRun: 5,
  /** Shown before "Show N more". */
  shown: 3
} as const

export const SUGGESTION_SOURCES = ['slack', 'linear', 'github'] as const
export type SuggestionSource = (typeof SUGGESTION_SOURCES)[number]

/** One next step, as clients draw it. */
export type Suggestion = {
  id: string
  title: string
  why: string
  /** The message Start puts in the bot's message box. */
  ask: string
  link?: string
  /** Read from the link's host, for its mark and label. */
  source?: SuggestionSource
  createdAt: number
}

/** A link as the thing it names: lower case, no query or fragment, and no tail past a GitHub PR or
 *  issue number or a Linear issue key, so `…/pull/12/files#r1` and `…/pull/12` are one. */
function normalizedLink(link: string): string | null {
  try {
    const url = new URL(link)
    const parts = url.pathname.toLowerCase().split('/').filter(Boolean)
    const github = parts.findIndex((part) => part === 'pull' || part === 'issues')
    const linear = parts.indexOf('issue')
    const kept =
      github !== -1 && /^\d+$/.test(parts[github + 1] ?? '')
        ? parts.slice(0, github + 2)
        : linear !== -1 && parts[linear + 1]
          ? parts.slice(0, linear + 2)
          : parts
    return `${url.hostname.toLowerCase().replace(/^www\./, '')}/${kept.join('/')}`
  } catch {
    return null
  }
}

/** What makes two suggestions the same: the thing their link names, else their title. */
export function suggestionKey(suggestion: { title: string; link?: string }): string {
  const link = suggestion.link ? normalizedLink(suggestion.link) : null
  return link ? `link:${link}` : `title:${suggestionTitleKey(suggestion.title)}`
}

/** Titles match ignoring case and spacing, so a reworded-by-whitespace title is the same one. */
export function suggestionTitleKey(title: string): string {
  return title.toLowerCase().replace(/\s+/g, ' ').trim()
}

export function suggestionSource(link: string | undefined): SuggestionSource | undefined {
  if (!link) {
    return undefined
  }
  try {
    const host = new URL(link).hostname
    if (host === 'slack.com' || host.endsWith('.slack.com')) {
      return 'slack'
    }
    if (host === 'linear.app' || host.endsWith('.linear.app')) {
      return 'linear'
    }
    return host === 'github.com' || host.endsWith('.github.com') ? 'github' : undefined
  } catch {
    return undefined
  }
}

/** A short name for a suggestion's link: `repo#12` or `repo` for GitHub, the issue key for Linear, else the host. */
export function suggestionLinkLabel(link: string): string {
  try {
    const url = new URL(link)
    const parts = url.pathname.split('/').filter(Boolean)
    const github = /^(pull|issues)$/.test(parts[2] ?? '') && /^\d+$/.test(parts[3] ?? '')
    if (suggestionSource(link) === 'github' && parts[1]) {
      return github ? `${parts[1]}#${parts[3]}` : parts[1]
    }
    const linearIssue = parts.indexOf('issue')
    if (suggestionSource(link) === 'linear' && linearIssue !== -1 && parts[linearIssue + 1]) {
      return parts[linearIssue + 1]
    }
    return url.hostname.replace(/^www\./, '')
  } catch {
    return link
  }
}

/** Credential-shaped query or fragment names a link could carry, e.g. `?access_token=`. */
const CREDENTIAL_PARAM =
  /token|secret|passw|api[_-]?key|access[_-]?key|signature|^sig$|auth|credential|session/i

/** A link that names a credential in its text, or in a query or fragment parameter. */
export function linkCarriesCredential(link: string): boolean {
  if (containsSecretLike(link)) {
    return true
  }
  try {
    const url = new URL(link)
    const names = [
      ...url.searchParams.keys(),
      ...new URLSearchParams(url.hash.replace(/^#/, '')).keys()
    ]
    return (
      url.username !== '' ||
      url.password !== '' ||
      names.some((name) => CREDENTIAL_PARAM.test(name))
    )
  } catch {
    return true
  }
}

export function lookAroundConnectorVerbAllowed(verb: string, args: { join?: boolean; download?: unknown }): boolean {
  if (verb === 'check') {
    return args.join !== true
  }
  if (verb === 'read') {
    return args.download === undefined
  }
  return verb === 'find' || verb === 'capabilities' || verb === 'places'
}
