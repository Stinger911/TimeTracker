import en from './locales/en.json'

type Dict = Record<string, string>

const locales: Record<string, Dict> = { en: en as Dict }
const available = Object.keys(locales)

const picked = (): string => {
  const langs = typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : ['en']
  for (const l of langs) {
    const base = (l || '').split('-')[0]
    if (available.includes(base)) return base
  }
  return 'en'
}

export const LOCALE = picked()
const dict: Dict = locales[LOCALE] ?? locales.en

export function t(key: string, vars?: Record<string, string | number>): string {
  let s = dict[key] ?? locales.en[key] ?? key
  if (vars) {
    for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v))
  }
  return s
}

const pad = (n: number) => String(n).padStart(2, '0')

/** "23:41" — mm:ss, kid-facing. */
export function fmtRemaining(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`
}

/** "16:30" in the device locale-ish 24h form used across the parent screens. */
export function fmtClock(ts: number): string {
  const d = new Date(ts)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Session lengths under a minute are shown in seconds, not as "0 min". */
export function fmtSessionLen(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  if (s < 60) return t('dash.sec', { n: s })
  return t('dash.min', { n: Math.round(s / 60) })
}

export function fmtMinutes(sec: number): string {
  const m = Math.round(Math.max(0, sec) / 60)
  return t('dash.min', { n: m })
}
