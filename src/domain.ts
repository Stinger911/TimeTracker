// Pure budget engine. No DOM, no storage, no clock reads: every function takes `now`.
//
// Model: a day is a list of windows (Period), each with its own budget in minutes.
// Budgets are independent — minutes unused in the morning window do not carry into the
// evening one. Time outside every window is never charged. Windows may not overlap;
// when they do, the earlier window owns the overlap and the later one is truncated.
//
// Portable as-is to Swift later; this file is the part worth porting first.

export type Period = {
  id: string
  start: string // "07:00"
  end: string // "08:00" — must be after start, same day
  minutes: number
}

export type Settings = {
  weekday: Period[]
  weekend: Period[]
  graceMinutes: number
  graceEnabled: boolean
  freePassDay: string | null // "YYYY-MM-DD"
  defaultCapMinutes: number // 0 = no per-session cap
  /** Hold the screen awake while a countdown runs (Screen Wake Lock). */
  keepAwake: boolean
  /** Which sound plays when the countdown stops — a sounds.ts id, 'none' = silent. */
  stopSound: string
}

export type GraceGrant = { day: string; periodId: string } | null

export type Session = {
  id: string
  start: number
  end: number | null
  source: 'manual' | 'grace'
  /** Optional shorter length for this session, chosen by the parent at hand-over. */
  capMinutes?: number | null
}

export type Span = { period: Period; start: number; end: number }

export type Phase = 'outside' | 'free' | 'available' | 'warning' | 'running' | 'exhausted'

export type State = {
  phase: Phase
  period: Period | null
  spanStart: number
  spanEnd: number
  budgetSec: number
  usedSec: number
  remainingSec: number
  windowOpen: boolean
  nextOpen: number | null
  nextBudgetSec: number
  running: Session | null
  graceAvailable: boolean
  graceUsedToday: boolean
  freePass: boolean
  /** The cap of the running session, if it has one. */
  capMinutes: number | null
}

export const DEFAULT_SETTINGS: Settings = {
  weekday: [{ id: 'wd-1', start: '16:30', end: '19:30', minutes: 60 }],
  weekend: [{ id: 'we-1', start: '09:00', end: '19:30', minutes: 90 }],
  graceMinutes: 5,
  graceEnabled: true,
  freePassDay: null,
  defaultCapMinutes: 0,
  keepAwake: true,
  stopSound: 'chime',
}

const pad = (n: number) => String(n).padStart(2, '0')

export const dayKey = (t: number): string => {
  const d = new Date(t)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export const dayStartOf = (t: number): number => {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

const atMinutes = (dayStart: number, minutes: number): number => {
  const d = new Date(dayStart)
  d.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0)
  return d.getTime()
}

const hmToMinutes = (hm: string): number => {
  const [h, m] = String(hm ?? '').split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}

export const isWeekend = (t: number): boolean => {
  const w = new Date(t).getDay()
  return w === 0 || w === 6
}

let counter = 0
export const newPeriod = (start = '16:00', end = '17:00', minutes = 30): Period => ({
  id: `p${Date.now().toString(36)}${(counter++).toString(36)}`,
  start,
  end,
  minutes,
})

/** Sorted by start, minutes clamped. Invalid windows are kept so the editor can show
 *  them; spansForDay is what skips a window whose end is not after its start. */
export function normalizePeriods(list: Period[] | undefined): Period[] {
  if (!Array.isArray(list)) return []
  return list
    .filter((p) => p && typeof p.start === 'string' && typeof p.end === 'string')
    .map((p) => ({
      id: p.id || newPeriod().id,
      start: p.start,
      end: p.end,
      minutes: Math.max(0, Math.min(600, Math.round(Number(p.minutes) || 0))),
    }))
    .sort((a, b) => hmToMinutes(a.start) - hmToMinutes(b.start))
}

export const periodsForDay = (dayStart: number, s: Settings): Period[] =>
  normalizePeriods(isWeekend(dayStart) ? s.weekend : s.weekday)

export const isValidPeriod = (p: Period): boolean => hmToMinutes(p.end) > hmToMinutes(p.start)

/** The day's windows as absolute intervals, overlaps truncated to the earlier window. */
export function spansForDay(dayStart: number, s: Settings): Span[] {
  const out: Span[] = []
  let cursor = dayStart
  for (const p of periodsForDay(dayStart, s)) {
    if (!isValidPeriod(p)) continue
    const start = Math.max(atMinutes(dayStart, hmToMinutes(p.start)), cursor)
    const end = atMinutes(dayStart, hmToMinutes(p.end))
    if (end <= start) continue
    out.push({ period: p, start, end })
    cursor = end
  }
  return out
}

export const spanAt = (spans: Span[], now: number): Span | null =>
  spans.find((sp) => now >= sp.start && now < sp.end) ?? null

/** Seconds charged inside one window. Windows never overlap, so no double counting. */
export function usageForSpan(span: Span, sessions: Session[], now: number): number {
  let ms = 0
  for (const ses of sessions) {
    const end = ses.end ?? now
    if (end <= ses.start) continue
    const from = Math.max(ses.start, span.start)
    const to = Math.min(end, span.end)
    if (to > from) ms += to - from
  }
  return Math.round(ms / 1000)
}

export function usageForDay(dayStart: number, sessions: Session[], s: Settings, now: number): number {
  if (s.freePassDay === dayKey(dayStart)) return 0
  return spansForDay(dayStart, s).reduce((sum, sp) => sum + usageForSpan(sp, sessions, now), 0)
}

export function budgetForDay(dayStart: number, s: Settings): number {
  return periodsForDay(dayStart, s).reduce(
    (sum, p) => sum + (isValidPeriod(p) ? p.minutes * 60 : 0),
    0,
  )
}

export function daySummaries(
  dayStarts: number[],
  sessions: Session[],
  s: Settings,
  now: number,
): Array<{ dayStart: number; usedSec: number; budgetSec: number }> {
  return dayStarts.map((ds) => ({
    dayStart: ds,
    usedSec: usageForDay(ds, sessions, s, now),
    budgetSec: budgetForDay(ds, s),
  }))
}

const graceCovers = (grace: GraceGrant, key: string, periodId: string): boolean =>
  !!grace && grace.day === key && grace.periodId === periodId

export function computeState(
  now: number,
  sessions: Session[],
  s: Settings,
  grace: GraceGrant,
): State {
  const ds = dayStartOf(now)
  const key = dayKey(ds)
  const freePass = s.freePassDay === key
  const spans = spansForDay(ds, s)
  const running = sessions.find((x) => x.end === null && x.start <= now) ?? null
  const active = spanAt(spans, now)
  const graceUsedToday = !!grace && grace.day === key

  // A session may carry a shorter cap than the window's budget.
  const capLeft = running?.capMinutes
    ? Math.max(0, running.capMinutes * 60 - (now - running.start) / 1000)
    : Number.POSITIVE_INFINITY

  if (freePass) {
    const budgetSec = budgetForDay(ds, s)
    return {
      phase: 'free',
      period: active?.period ?? null,
      spanStart: active?.start ?? 0,
      spanEnd: active?.end ?? 0,
      budgetSec,
      usedSec: 0,
      remainingSec: Math.max(0, Math.min(budgetSec, capLeft)),
      windowOpen: true,
      nextOpen: null,
      nextBudgetSec: 0,
      running,
      graceAvailable: false,
      graceUsedToday,
      freePass: true,
      capMinutes: running?.capMinutes ?? null,
    }
  }

  if (active) {
    const usedSec = usageForSpan(active, sessions, now)
    const granted = graceCovers(grace, key, active.period.id)
    const budgetSec = active.period.minutes * 60 + (granted ? s.graceMinutes * 60 : 0)
    const remainingSec = Math.max(0, Math.min(budgetSec - usedSec, capLeft))
    const phase: Phase =
      remainingSec <= 0
        ? 'exhausted'
        : running
          ? 'running'
          : remainingSec <= 300
            ? 'warning'
            : 'available'
    return {
      phase,
      period: active.period,
      spanStart: active.start,
      spanEnd: active.end,
      budgetSec,
      usedSec,
      remainingSec,
      windowOpen: true,
      nextOpen: null,
      nextBudgetSec: 0,
      running,
      graceAvailable: s.graceEnabled && !granted && remainingSec <= 0,
      graceUsedToday,
      freePass: false,
      capMinutes: running?.capMinutes ?? null,
    }
  }

  // Outside every window: say when the next one opens and what it carries.
  const later = spans.find((sp) => sp.start > now)
  let nextOpen: number | null = null
  let nextBudgetSec = 0
  if (later) {
    nextOpen = later.start
    nextBudgetSec = later.period.minutes * 60
  } else {
    for (let i = 1; i <= 7 && nextOpen === null; i++) {
      const dsNext = dayStartOf(ds + i * 26 * 3_600_000)
      const first = spansForDay(dsNext, s)[0]
      if (first) {
        nextOpen = first.start
        nextBudgetSec = first.period.minutes * 60
      }
    }
  }

  return {
    phase: 'outside',
    period: null,
    spanStart: 0,
    spanEnd: 0,
    budgetSec: 0,
    usedSec: 0,
    remainingSec: 0,
    windowOpen: false,
    nextOpen,
    nextBudgetSec,
    running,
    graceAvailable: false,
    graceUsedToday,
    freePass: false,
    capMinutes: running?.capMinutes ?? null,
  }
}

/**
 * The moment a running session must stop: its own cap, that window's budget, or the
 * window closing, whichever comes first. May return a future timestamp; the caller stops
 * only when the result is <= now. Infinity on a free pass.
 */
export function stopPoint(
  now: number,
  sessions: Session[],
  s: Settings,
  grace: GraceGrant,
): number {
  const ds = dayStartOf(now)
  const key = dayKey(ds)
  if (s.freePassDay === key) return Number.POSITIVE_INFINITY

  const spans = spansForDay(ds, s)
  const running = sessions.find((x) => x.end === null && x.start <= now)
  if (!running) return spanAt(spans, now)?.end ?? Number.POSITIVE_INFINITY

  const capLimit = running.capMinutes
    ? running.start + running.capMinutes * 60_000
    : Number.POSITIVE_INFINITY

  const active = spanAt(spans, now)
  if (!active) {
    // The session outlived its window (app closed): stop it at the last window's end.
    const lastEnd = spans
      .filter((sp) => sp.end <= now)
      .map((sp) => sp.end)
      .pop()
    return Math.min(capLimit, Math.max(running.start, lastEnd ?? running.start))
  }

  const granted = graceCovers(grace, key, active.period.id)
  const budget = active.period.minutes * 60 + (granted ? s.graceMinutes * 60 : 0)
  const charged = usageForSpan(
    active,
    sessions.filter((x) => x.id !== running.id),
    now,
  )
  const left = Math.max(0, budget - charged)
  const from = Math.max(running.start, active.start)
  const available = (active.end - from) / 1000
  const windowLimit = available >= left ? Math.min(active.end, from + left * 1000) : active.end
  return Math.min(windowLimit, capLimit)
}

/** One bonus per day, attached to the window that was open when it was granted. */
export function grantGrace(grace: GraceGrant, now: number, s: Settings): GraceGrant {
  if (!s.graceEnabled) return grace
  const key = dayKey(now)
  const active = spanAt(spansForDay(dayStartOf(now), s), now)
  if (!active) return grace
  if (grace && grace.day === key && grace.periodId === active.period.id) return grace
  return { day: key, periodId: active.period.id }
}
