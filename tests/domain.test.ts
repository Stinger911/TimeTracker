import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_SETTINGS,
  computeState,
  dayKey,
  dayStartOf,
  grantGrace,
  splitByDay,
  stopPoint,
  usageForDay,
  windowForDay,
  type Session,
  type Settings,
} from '../src/domain.ts'

// Nov 2026: the 24th is a Tuesday, the 28th a Saturday.
const T = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m, 0, 0).getTime()
const TUESDAY = T(24, 12)
const SATURDAY = T(28, 12)

const s = (over: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, ...over })

const ses = (start: number, end: number | null, id = `s${start}`): Session => ({
  id,
  start,
  end,
  source: 'manual',
})

test('time before the window is not charged', () => {
  const sessions = [ses(T(24, 15), T(24, 17))]
  assert.equal(usageForDay(dayStartOf(TUESDAY), sessions, s(), T(24, 18)), 30 * 60)
})

test('time after the window closes is not charged', () => {
  // 19:00–21:00 with the window closing at 19:30: only 30 minutes are billed.
  const sessions = [ses(T(24, 19), T(24, 21))]
  assert.equal(usageForDay(dayStartOf(TUESDAY), sessions, s(), T(24, 22)), 30 * 60)
})

test('session straddling midnight splits per day', () => {
  const settings = s({ weekdayStart: '09:00', weekdayEnd: '23:00' })
  const sessions = [ses(T(24, 22), T(25, 0, 30))]
  assert.equal(usageForDay(dayStartOf(T(24, 12)), sessions, settings, T(25, 8)), 60 * 60)
  // Same session, day two, outside the window: nothing charged there.
  assert.equal(usageForDay(dayStartOf(T(25, 12)), sessions, settings, T(25, 8)), 0)
  assert.equal(splitByDay(T(24, 22), T(25, 0, 30)).length, 2)
})

test('weekend budget differs from weekday', () => {
  assert.equal(computeState(TUESDAY, [], s(), null).budgetSec, 60 * 60)
  assert.equal(computeState(SATURDAY, [], s(), null).budgetSec, 90 * 60)
})

test('open session is billed up to now', () => {
  const sessions = [ses(T(24, 17), null)]
  assert.equal(usageForDay(dayStartOf(TUESDAY), sessions, s(), T(24, 17, 10)), 10 * 60)
})

test('free pass charges nothing and reports the free phase', () => {
  const settings = s({ freePassDay: dayKey(TUESDAY) })
  const sessions = [ses(T(24, 17), T(24, 18))]
  assert.equal(usageForDay(dayStartOf(TUESDAY), sessions, settings, T(24, 19)), 0)
  assert.equal(computeState(T(24, 19), sessions, settings, null).phase, 'free')
})

test('exhausted after the budget, grace adds minutes once per day', () => {
  const sessions = [ses(T(24, 16, 30), T(24, 17, 30))]
  const spent = computeState(T(24, 18), sessions, s(), null)
  assert.equal(spent.remainingSec, 0)
  assert.equal(spent.phase, 'exhausted')
  assert.equal(spent.graceAvailable, true)

  const granted = grantGrace(null, T(24, 18), s())
  assert.equal(granted, dayKey(TUESDAY))
  const afterGrace = computeState(T(24, 18), sessions, s(), granted)
  assert.equal(afterGrace.remainingSec, 5 * 60)
  // Exactly the last five minutes: the ring goes amber, which is the intended signal.
  assert.equal(afterGrace.phase, 'warning')

  // Second grant on the same day is a no-op.
  assert.equal(grantGrace(granted, T(24, 18, 30), s()), granted)
  // Next day it is available again.
  assert.equal(grantGrace(granted, T(25, 18), s()), dayKey(T(25, 18)))
})

test('grace is ignored when disabled', () => {
  assert.equal(grantGrace(null, T(24, 18), s({ graceEnabled: false })), null)
})

test('phases: outside, available, warning, running', () => {
  assert.equal(computeState(T(24, 10), [], s(), null).phase, 'outside')
  assert.equal(computeState(T(24, 17), [], s(), null).phase, 'available')

  const nearly = [ses(T(24, 16, 30), T(24, 17, 25))]
  assert.equal(computeState(T(24, 17, 30), nearly, s(), null).phase, 'warning')

  const running = [ses(T(24, 17), null)]
  assert.equal(computeState(T(24, 17, 5), running, s(), null).phase, 'running')
})

test('outside the window reports the next opening', () => {
  const st = computeState(T(24, 10), [], s(), null)
  assert.equal(st.nextOpen, T(24, 16, 30))
})

test('stopPoint is the moment the budget runs out', () => {
  const sessions = [ses(T(24, 16, 30), null)]
  assert.equal(stopPoint(T(24, 16, 45), sessions, s(), null), T(24, 17, 30))
})

test('stopPoint accounts for time already spent today', () => {
  const sessions = [ses(T(24, 16, 30), T(24, 17, 0), 'a'), ses(T(24, 17, 10), null, 'b')]
  // 30 min already charged, 30 min left, second session started 17:10 -> ends 17:40.
  assert.equal(stopPoint(T(24, 17, 15), sessions, s(), null), T(24, 17, 40))
})

test('stopPoint is clamped by the window end and is infinite on a free pass', () => {
  // 60 minutes of budget left but only 30 minutes of window: the window wins.
  assert.equal(stopPoint(T(24, 19, 0), [ses(T(24, 19), null)], s(), null), T(24, 19, 30))
  const free = s({ freePassDay: dayKey(TUESDAY) })
  assert.equal(stopPoint(T(24, 17), [ses(T(24, 17), null)], free, null), Number.POSITIVE_INFINITY)
})

test('window defaults are sane and ordered', () => {
  const win = windowForDay(dayStartOf(TUESDAY), s())
  assert.ok(win.start < win.end)
})
