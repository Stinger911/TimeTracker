// Pure budget engine. No DOM, no storage, no clock reads: every function takes `now`.
// Portable as-is to Swift later; this file is the part worth porting first.

export type Settings = {
  weekdayMinutes: number
  weekendMinutes: number
  weekdayStart: string // "16:30"
  weekdayEnd: string
  weekendStart: string
  weekendEnd: string
  graceMinutes: number
  graceEnabled: boolean
  freePassDay: string | null // "YYYY-MM-DD"
}

export type Session = {
  id: string
  start: number
  end: number | null
  source: 'manual' | 'grace'
}

export type Phase = 'outside' | 'free' | 'available' | 'warning' | 'running' | 'exhausted'

export type State = {
  phase: Phase
  remainingSec: number
  usedSec: number
  budgetSec: number
  windowOpen: boolean
  windowStart: number
  windowEnd: number
  nextOpen: number | null
  running: Session | null
  graceAvailable: boolean
  graceUsedToday: boolean
  freePass: boolean
}

export const DEFAULT_SETTINGS: Settings = {
  weekdayMinutes: 60,
  weekendMinutes: 90,
  weekdayStart: '16:30',
  weekdayEnd: '19:30',
  weekendStart: '09:00',
  weekendEnd: '19:30',
  graceMinutes: 5,
  graceEnabled: true,
  freePassDay: null,
}

const DAY = 86_400_000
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
  const [h, m] = hm.split(':').map(Number)
  return h * 60 + m
}

export const isWeekend = (t: number): boolean => {
  const w = new Date(t).getDay()
  return w === 0 || w === 6
}

/** Window for the local day containing `dayStart`. Handles windows that cross midnight. */
export function windowForDay(dayStart: number, s: Settings): { start: number; end: number } {
  const weekend = isWeekend(dayStart)
  const startMin = hmToMinutes(weekend ? s.weekendStart : s.weekdayStart)
  const endMin = hmToMinutes(weekend ? s.weekendEnd : s.weekdayEnd)
  const start = atMinutes(dayStart, startMin)
  let end = atMinutes(dayStart, endMin)
  if (end <= start) end += DAY
  return { start, end }
}

export function budgetSeconds(dayStart: number, s: Settings): number {
  return (isWeekend(dayStart) ? s.weekendMinutes : s.weekdayMinutes) * 60
}

/** Splits [from,to) at local midnights. */
export function splitByDay(from: number, to: number): Array<[number, number]> {
  const out: Array<[number, number]> = []
  let t = from
  while (t < to) {
    const ds = dayStartOf(t)
    const nextMidnight = dayStartOf(ds + 26 * 3_600_000)
    const end = Math.min(to, nextMidnight)
    out.push([t, end])
    if (end <= t) break
    t = end
  }
  return out
}

/** Seconds charged against the cartoon budget for one local day. */
export function usageForDay(dayStart: number, sessions: Session[], s: Settings, now: number): number {
  const key = dayKey(dayStart)
  if (s.freePassDay === key) return 0
  const win = windowForDay(dayStart, s)
  let ms = 0
  for (const ses of sessions) {
    const end = ses.end ?? now
    if (end <= ses.start) continue
    for (const [a0, a1] of splitByDay(ses.start, end)) {
      if (dayKey(a0) !== key) continue
      const from = Math.max(a0, win.start)
      const to = Math.min(a1, win.end)
      if (to > from) ms += to - from
    }
  }
  return Math.round(ms / 1000)
}

export function usageForDays(
  lastDayStarts: number[],
  sessions: Session[],
  s: Settings,
  now: number,
): Array<{ dayStart: number; usedSec: number; budgetSec: number }> {
  return lastDayStarts.map((ds) => ({
    dayStart: ds,
    usedSec: usageForDay(ds, sessions, s, now),
    budgetSec: budgetSeconds(ds, s),
  }))
}

export function computeState(
  now: number,
  sessions: Session[],
  s: Settings,
  graceUsedDay: string | null,
): State {
  const ds = dayStartOf(now)
  const key = dayKey(ds)
  const win = windowForDay(ds, s)
  const freePass = s.freePassDay === key
  const usedSec = usageForDay(ds, sessions, s, now)
  const graceUsedToday = graceUsedDay === key
  const budgetSec = budgetSeconds(ds, s) + (graceUsedToday ? s.graceMinutes * 60 : 0)
  const remainingSec = Math.max(0, budgetSec - usedSec)
  const running = sessions.find((x) => x.end === null && x.start <= now) ?? null
  const windowOpen = freePass || (now >= win.start && now < win.end)
  const graceAvailable = s.graceEnabled && !graceUsedToday && remainingSec <= 0

  let phase: Phase
  if (freePass) phase = 'free'
  else if (remainingSec <= 0) phase = 'exhausted'
  else if (running) phase = 'running'
  else if (!windowOpen) phase = 'outside'
  else phase = remainingSec <= 300 ? 'warning' : 'available'

  let nextOpen: number | null = null
  if (!windowOpen && !freePass) {
    if (now < win.start) nextOpen = win.start
    else {
      const tomorrow = dayStartOf(ds + 26 * 3_600_000)
      nextOpen = windowForDay(tomorrow, s).start
    }
  }

  return {
    phase,
    remainingSec,
    usedSec,
    budgetSec,
    windowOpen,
    windowStart: win.start,
    windowEnd: win.end,
    nextOpen,
    running,
    graceAvailable,
    graceUsedToday,
    freePass,
  }
}

/**
 * The moment a running session must stop: budget exhaustion or window close,
 * whichever comes first. May return a future timestamp; the caller stops the
 * session only when the result is <= now. Infinity when the day is a free pass.
 */
export function stopPoint(
  now: number,
  sessions: Session[],
  s: Settings,
  graceUsedDay: string | null,
): number {
  const ds = dayStartOf(now)
  const key = dayKey(ds)
  if (s.freePassDay === key) return Number.POSITIVE_INFINITY
  const win = windowForDay(ds, s)

  const running = sessions.find((x) => x.end === null && x.start <= now)
  if (!running) return win.end

  const budget = budgetSeconds(ds, s) + (graceUsedDay === key ? s.graceMinutes * 60 : 0)
  const clipped = (a0: number, a1: number) =>
    Math.max(0, (Math.min(a1, win.end) - Math.max(a0, win.start)) / 1000)

  // Time already charged today by finished sessions.
  let charged = 0
  for (const ses of sessions) {
    if (ses.id === running.id) continue
    const end = ses.end ?? now
    if (end <= ses.start) continue
    for (const [a0, a1] of splitByDay(ses.start, end)) {
      if (dayKey(a0) === key) charged += clipped(a0, a1)
    }
  }

  let left = Math.max(0, budget - charged)
  for (const [a0, a1] of splitByDay(running.start, win.end)) {
    const from = Math.max(a0, win.start)
    const to = Math.min(a1, win.end)
    if (to <= from) continue
    const secs = (to - from) / 1000
    if (secs >= left) return Math.min(win.end, from + left * 1000)
    left -= secs
  }
  return win.end
}

/** Adds `seconds` of grace to today's budget, at most once per day. */
export function grantGrace(graceUsedDay: string | null, now: number, s: Settings): string | null {
  if (!s.graceEnabled) return graceUsedDay
  const key = dayKey(now)
  return graceUsedDay === key ? graceUsedDay : key
}
