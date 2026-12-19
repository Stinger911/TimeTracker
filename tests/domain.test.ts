import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_SETTINGS,
  budgetForDay,
  computeState,
  dayKey,
  dayStartOf,
  daySummaries,
  grantGrace,
  isValidPeriod,
  normalizePeriods,
  spansForDay,
  stopPoint,
  usageForDay,
  usageForSpan,
  type Period,
  type Settings,
} from '../src/domain.ts'

// Nov 2026: the 23rd is a Monday, the 24th a Tuesday, the 28th a Saturday, the 29th a Sunday.
const T = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m, 0, 0).getTime()
const TUESDAY = T(24, 12)
const SATURDAY = T(28, 12)

const p = (start: string, end: string, minutes: number, id = `${start}-${end}`): Period => ({
  id,
  start,
  end,
  minutes,
})

/** Morning 20 minutes, evening 40 minutes, on both weekday and weekend. */
const TWO: Period[] = [p('07:00', '08:00', 20, 'morning'), p('17:00', '19:30', 40, 'evening')]

const s = (over: Partial<Settings> = {}): Settings => ({
  ...DEFAULT_SETTINGS,
  weekday: TWO.map((x) => ({ ...x })),
  weekend: TWO.map((x) => ({ ...x })),
  ...over,
})

const ses = (start: number, end: number | null, id = `s${start}`) => ({
  id,
  start,
  end,
  source: 'manual' as const,
})

test('each window keeps its own budget', () => {
  const sessions = [ses(T(24, 7, 10), T(24, 7, 20))]
  const morning = computeState(T(24, 7, 25), sessions, s(), null)
  assert.equal(morning.period?.id, 'morning')
  assert.equal(morning.usedSec, 10 * 60)
  assert.equal(morning.remainingSec, 10 * 60)

  const evening = computeState(T(24, 17, 5), sessions, s(), null)
  assert.equal(evening.period?.id, 'evening')
  assert.equal(evening.usedSec, 0) // the morning session does not touch the evening budget
  assert.equal(evening.remainingSec, 40 * 60)
})

test('a session crossing the gap is split between the windows', () => {
  const sessions = [ses(T(24, 7, 50), T(24, 17, 20))]
  const spans = spansForDay(dayStartOf(TUESDAY), s())
  assert.equal(usageForSpan(spans[0], sessions, T(24, 18)), 10 * 60)
  assert.equal(usageForSpan(spans[1], sessions, T(24, 18)), 20 * 60)
  assert.equal(usageForDay(dayStartOf(TUESDAY), sessions, s(), T(24, 18)), 30 * 60)
})

test('outside every window reports the next one and its budget', () => {
  const st = computeState(T(24, 12), [], s(), null)
  assert.equal(st.phase, 'outside')
  assert.equal(st.period, null)
  assert.equal(st.nextOpen, T(24, 17))
  assert.equal(st.nextBudgetSec, 40 * 60)
})

test('after the last window the next opening is tomorrow morning', () => {
  const st = computeState(T(24, 21), [], s(), null)
  assert.equal(st.phase, 'outside')
  assert.equal(st.nextOpen, T(25, 7))
  assert.equal(st.nextBudgetSec, 20 * 60)
})

test('exhausting one window leaves the other intact', () => {
  const sessions = [ses(T(24, 7, 0), T(24, 7, 20))]
  const spent = computeState(T(24, 7, 30), sessions, s(), null)
  assert.equal(spent.phase, 'exhausted')
  assert.equal(spent.remainingSec, 0)
  assert.equal(spent.graceAvailable, true)

  assert.equal(computeState(T(24, 17, 10), sessions, s(), null).remainingSec, 40 * 60)
  // Tomorrow morning carries a fresh 20 minutes.
  assert.equal(computeState(T(25, 7, 10), sessions, s(), null).remainingSec, 20 * 60)
})

test('grace attaches to the window it was granted in', () => {
  const sessions = [ses(T(24, 7, 0), T(24, 7, 20))]
  const grant = grantGrace(null, T(24, 7, 30), s())
  assert.deepEqual(grant, { day: dayKey(TUESDAY), periodId: 'morning' })

  assert.equal(computeState(T(24, 7, 30), sessions, s(), grant).remainingSec, 5 * 60)

  const evening = computeState(T(24, 17, 10), sessions, s(), grant)
  assert.equal(evening.remainingSec, 40 * 60) // no inheritance
  assert.equal(evening.graceUsedToday, true)

  assert.deepEqual(grantGrace(grant, T(24, 7, 40), s()), grant) // same window: no-op
  assert.deepEqual(grantGrace(grant, T(24, 17, 10), s()), {
    day: dayKey(TUESDAY),
    periodId: 'evening',
  })
})

test('grace is ignored when disabled', () => {
  assert.equal(grantGrace(null, T(24, 7, 10), s({ graceEnabled: false })), null)
})

test('stopPoint is the window budget, not the window end', () => {
  assert.equal(stopPoint(T(24, 7, 5), [ses(T(24, 7, 0), null)], s(), null), T(24, 7, 20))
  assert.equal(stopPoint(T(24, 19, 0), [ses(T(24, 19, 0), null)], s(), null), T(24, 19, 30))
})

test('stopPoint counts only the active window earlier sessions', () => {
  const sessions = [ses(T(24, 7, 0), T(24, 7, 10), 'a'), ses(T(24, 7, 30), null, 'b')]
  // 10 of 20 minutes spent in this window, so the running session gets 10 more: 07:40.
  assert.equal(stopPoint(T(24, 7, 35), sessions, s(), null), T(24, 7, 40))
})

test('stopPoint stops a session that outlived its window', () => {
  assert.equal(stopPoint(T(24, 9, 0), [ses(T(24, 7, 30), null)], s(), null), T(24, 8, 0))
})

test('stopPoint is infinite on a free pass', () => {
  const free = s({ freePassDay: dayKey(TUESDAY) })
  assert.equal(stopPoint(T(24, 17), [ses(T(24, 17), null)], free, null), Number.POSITIVE_INFINITY)
})

test('overlapping windows: the earlier one owns the overlap', () => {
  const settings = s({ weekday: [p('07:00', '09:00', 60), p('08:00', '10:00', 60)] })
  const spans = spansForDay(dayStartOf(TUESDAY), settings)
  assert.equal(spans.length, 2)
  assert.equal(spans[0].start, T(24, 7))
  assert.equal(spans[0].end, T(24, 9))
  assert.equal(spans[1].start, T(24, 9)) // truncated to where the first one ended
  assert.equal(spans[1].end, T(24, 10))
})

test('a window whose end is not after its start is ignored but kept', () => {
  const bad = p('09:00', '08:00', 30)
  const settings = s({ weekday: [bad, p('17:00', '18:00', 40)] })
  assert.equal(spansForDay(dayStartOf(TUESDAY), settings).length, 1)
  assert.equal(isValidPeriod(bad), false)
  assert.equal(settings.weekday.length, 2) // the editor still shows it
})

test('a day budget is the sum of its windows', () => {
  assert.equal(budgetForDay(dayStartOf(TUESDAY), s()), 60 * 60)
  const weekend = s({ weekend: [p('09:00', '10:00', 30), p('15:00', '16:00', 45)] })
  assert.equal(budgetForDay(dayStartOf(SATURDAY), weekend), 75 * 60)
})

test('weekday and weekend lists are separate', () => {
  const settings = s({ weekend: [p('09:00', '10:00', 30)] })
  assert.equal(spansForDay(dayStartOf(SATURDAY), settings).length, 1)
  assert.equal(spansForDay(dayStartOf(TUESDAY), settings).length, 2)
  assert.equal(computeState(SATURDAY, [], settings, null).phase, 'outside')
  assert.equal(computeState(T(28, 9, 30), [], settings, null).remainingSec, 30 * 60)
})

test('free pass zeroes the day and reports the free phase', () => {
  const settings = s({ freePassDay: dayKey(TUESDAY) })
  const sessions = [ses(T(24, 17, 0), T(24, 18, 0))]
  assert.equal(usageForDay(dayStartOf(TUESDAY), sessions, settings, T(24, 19)), 0)
  assert.equal(computeState(T(24, 19), sessions, settings, null).phase, 'free')
})

test('phase progression inside a window', () => {
  assert.equal(computeState(T(24, 7, 0), [], s(), null).phase, 'available')
  assert.equal(computeState(T(24, 7, 0), [ses(T(24, 7, 0), null)], s(), null).phase, 'running')
  const nearly = [ses(T(24, 7, 0), T(24, 7, 18))]
  assert.equal(computeState(T(24, 7, 19), nearly, s(), null).phase, 'warning')
  const spent = [ses(T(24, 7, 0), T(24, 7, 20))]
  assert.equal(computeState(T(24, 7, 21), spent, s(), null).phase, 'exhausted')
})

test('new settings keep the screen awake and chime at stop by default', () => {
  assert.equal(DEFAULT_SETTINGS.keepAwake, true)
  assert.equal(typeof DEFAULT_SETTINGS.stopSound, 'string')
  assert.notEqual(DEFAULT_SETTINGS.stopSound, 'none')
})

test('normalizePeriods sorts, clamps and keeps ids', () => {
  const list = normalizePeriods([
    { id: 'b', start: '17:00', end: '18:00', minutes: 400 },
    { id: 'a', start: '07:00', end: '08:00', minutes: -5 },
  ])
  assert.deepEqual(
    list.map((x) => x.id),
    ['a', 'b'],
  )
  assert.equal(list[0].minutes, 0)
  assert.equal(list[1].minutes, 400)
  assert.equal(normalizePeriods(undefined).length, 0)
})

test('seven-day summaries use each day own budget', () => {
  const monday = dayStartOf(T(23, 12))
  const sunday = dayStartOf(T(29, 12))
  const settings = s({ weekend: [p('09:00', '19:00', 120)] })
  const summary = daySummaries([monday, sunday], [], settings, T(24, 20))
  assert.equal(summary[0].budgetSec, 60 * 60) // weekday list: 20 + 40
  assert.equal(summary[1].budgetSec, 120 * 60) // weekend list
})

test('a session cap ends the session before the window budget', () => {
  const capped = { ...ses(T(24, 7, 0), null), capMinutes: 5 }
  assert.equal(stopPoint(T(24, 7, 2), [capped], s(), null), T(24, 7, 5))

  const at3 = computeState(T(24, 7, 3), [capped], s(), null)
  assert.equal(at3.capMinutes, 5)
  assert.equal(at3.remainingSec, 2 * 60)

  const at6 = computeState(T(24, 7, 6), [capped], s(), null)
  assert.equal(at6.remainingSec, 0)
  assert.equal(at6.phase, 'exhausted')
})

test('the cap does not eat the window budget', () => {
  const done = { ...ses(T(24, 7, 0), T(24, 7, 5)), capMinutes: 5 }
  const next = computeState(T(24, 7, 10), [done], s(), null)
  assert.equal(next.usedSec, 5 * 60)
  assert.equal(next.remainingSec, 15 * 60) // 20-minute window minus the 5 used
  assert.equal(next.capMinutes, null)
})

test('a cap longer than the window is clamped by the budget and window', () => {
  const long = { ...ses(T(24, 7, 0), null), capMinutes: 120 }
  // 20-minute budget runs out before the 08:00 window edge.
  assert.equal(stopPoint(T(24, 7, 2), [long], s(), null), T(24, 7, 20))
  const st = computeState(T(24, 7, 2), [long], s(), null)
  assert.equal(st.remainingSec, 18 * 60) // the window budget governs, not the 2-hour cap
})
