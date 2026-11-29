import './styles.css'
import {
  computeState,
  dayStartOf,
  dayKey,
  usageForDays,
  stopPoint,
  grantGrace,
  type State,
} from './domain'
import { load, save, verifyPin, setPin, toExport, fromExport } from './store'
import type { DB } from './store'
import { t, fmtRemaining, fmtClock, fmtMinutes } from './i18n'

const app = document.getElementById('app')!
const DAY = 86_400_000

type View = 'kid' | 'setup' | 'gate' | 'dash' | 'settings'

let db: DB = load()
let view: View = db.pin ? 'kid' : 'setup'
let pinBuf = ''
let setupFirst: string | null = null
let gateError = ''
let gateAction: (() => void) | null = null
let flashText = ''
let flashUntil = 0
let holdTimer = 0

const nowMs = () => Date.now()

function persist(): void {
  save(db)
}

function flash(text: string): void {
  flashText = text
  flashUntil = nowMs() + 3000
}

function openGate(action: () => void): void {
  pinBuf = ''
  gateError = ''
  gateAction = action
  view = 'gate'
  render()
}

function closeGate(): void {
  gateAction = null
  view = 'kid'
  render()
}

/** A session left open across an app kill is unknowable: drop it rather than bill it. */
function sanitize(): void {
  const now = nowMs()
  db.sessions = db.sessions.filter((s) => !(s.end === null && now - s.start > 6 * 3_600_000))
  for (const s of db.sessions) if (s.end === null && now < s.start) s.end = s.start
}

// ---------------------------------------------------------------- model

type KidModel = {
  remain: string
  status: string
  action: string
  disabled: boolean
  tone: 'go' | 'stop' | 'idle'
  color: string
  offset: number
  exhausted: boolean
}

const CIRC = 2 * Math.PI * 88

function kidModel(): KidModel {
  const st: State = computeState(nowMs(), db.sessions, db.settings, db.graceUsedDay)
  const frac = st.budgetSec > 0 ? Math.max(0, Math.min(1, st.remainingSec / st.budgetSec)) : 0
  const color = st.remainingSec <= 0 ? '#ef4444' : st.remainingSec <= 300 ? '#f59e0b' : '#22c55e'
  const running = !!st.running

  let remain = fmtRemaining(st.remainingSec)
  let status = t('kid.left')
  let action = running ? t('kid.stop') : t('kid.start')
  let disabled = false
  let tone: KidModel['tone'] = running ? 'stop' : 'go'
  let exhausted = false

  switch (st.phase) {
    case 'free':
      remain = '\u221e'
      status = t('kid.freeDay')
      action = running ? t('kid.stop') : t('kid.start')
      break
    case 'exhausted':
      remain = '0:00'
      status = t('kid.exhausted')
      action = t('kid.start')
      disabled = true
      tone = 'idle'
      exhausted = true
      break
    case 'outside':
      status = st.nextOpen ? t('kid.outside', { time: fmtClock(st.nextOpen) }) : t('kid.closedNow')
      disabled = true
      tone = 'idle'
      break
    case 'running':
      status = t('kid.running')
      break
    case 'warning':
      status = t('kid.warning')
      break
  }

  if (flashUntil > nowMs() && flashText) status = flashText

  return {
    remain,
    status,
    action,
    disabled,
    tone,
    color,
    offset: CIRC * (1 - frac),
    exhausted,
  }
}

// ---------------------------------------------------------------- render

function ringSvg(m: KidModel): string {
  return `<svg viewBox="0 0 200 200" class="ring" aria-hidden="true">
    <circle cx="100" cy="100" r="88" class="track" fill="none" stroke-width="12"/>
    <circle id="arc" cx="100" cy="100" r="88" fill="none" stroke-width="12" stroke-linecap="round"
      stroke="${m.color}" stroke-dasharray="${CIRC.toFixed(1)}" stroke-dashoffset="${m.offset.toFixed(1)}"
      transform="rotate(-90 100 100)"/>
  </svg>`
}

function renderKid(): string {
  const m = kidModel()
  return `<div class="kid${m.exhausted ? ' exhausted' : ''}">
    <div class="face" id="ring">
      ${ringSvg(m)}
      <div class="center">
        <div class="remain" id="remain">${m.remain}</div>
        <div class="status" id="status">${m.status}</div>
      </div>
    </div>
    <button class="big" id="action" data-action="toggle" data-tone="${m.tone}" ${
      m.disabled ? 'disabled' : ''
    }>${m.action}</button>
    <div class="hint">${t('kid.hint')}</div>
  </div>`
}

function renderKeypad(): string {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del']
  return `<div class="keypad">${keys
    .map((k) => {
      if (k === '') return '<div></div>'
      if (k === 'del') return `<button class="key wide" data-key="del">\u232b</button>`
      return `<button class="key" data-key="${k}">${k}</button>`
    })
    .join('')}</div>`
}

function renderDots(): string {
  return `<div class="dots">${[0, 1, 2, 3]
    .map((i) => `<div class="dot${i < pinBuf.length ? ' on' : ''}"></div>`)
    .join('')}</div>`
}

function renderGate(): string {
  return `<div class="gate">
    <h1>${t('gate.title')}</h1>
    ${renderDots()}
    <div class="err">${gateError}</div>
    ${renderKeypad()}
    <button class="btn ghost" data-action="gate-cancel">${t('gate.cancel')}</button>
  </div>`
}

function renderSetup(): string {
  const changing = !!db.pin
  const title = setupFirst === null ? (changing ? t('gate.newPin') : t('gate.newPin')) : t('gate.confirmPin')
  const dots = Math.min(pinBuf.length, 4)
  return `<div class="gate">
    <h1>${title}</h1>
    <div class="dots">${[0, 1, 2, 3]
      .map((i) => `<div class="dot${i < dots ? ' on' : ''}"></div>`)
      .join('')}</div>
    <div class="err">${gateError}</div>
    ${renderKeypad()}
    <button class="btn ghost" data-action="setup-cancel">${t('gate.cancel')}</button>
  </div>`
}

function renderDash(): string {
  const now = nowMs()
  const st = computeState(now, db.sessions, db.settings, db.graceUsedDay)
  const s = db.settings

  const weekStarts: number[] = []
  for (let i = 6; i >= 0; i--) weekStarts.push(dayStartOf(dayStartOf(now) - i * DAY))
  const week = usageForDays(weekStarts, db.sessions, s, now)
  const max = Math.max(...week.map((d) => d.budgetSec), 1)

  const bars = week
    .map((d) => {
      const label = new Intl.DateTimeFormat(undefined, { weekday: 'narrow' }).format(
        new Date(d.dayStart),
      )
      const h = Math.min(100, Math.round((d.usedSec / max) * 100))
      const over = d.usedSec > d.budgetSec
      return `<div class="barwrap"><div class="bar${over ? ' over' : ''}" style="height:${h}%"></div><span>${label}</span></div>`
    })
    .join('')

  const todayKey = dayKey(now)
  const todays = db.sessions
    .filter((x) => dayKey(x.start) === todayKey)
    .sort((a, b) => b.start - a.start)
  const rows = todays.length
    ? todays
        .map((x) => {
          const end = x.end ?? now
          const mins = Math.max(0, Math.round((end - x.start) / 60000))
          return `<div class="session"><b>${fmtClock(x.start)}\u2013${
            x.end ? fmtClock(x.end) : t('kid.running')
          }</b><span>${t('dash.min', { n: mins })} \u00b7 ${t(
            x.source === 'grace' ? 'dash.source.grace' : 'dash.source.manual',
          )}</span></div>`
        })
        .join('')
    : `<div class="session"><span>${t('dash.noSessions')}</span></div>`

  const win = `${fmtClock(st.windowStart)}\u2013${fmtClock(st.windowEnd)}`
  const windowLine = st.freePass
    ? t('dash.freePassOn')
    : st.windowOpen
      ? t('dash.windowOpen')
      : t('dash.windowClosed')
  const weekTotal = week.reduce((sum, d) => sum + d.usedSec, 0)
  const graceBtn = st.graceAvailable
    ? `<button class="btn primary" data-action="grace">${t('dash.grace', { min: s.graceMinutes })}</button>`
    : st.graceUsedToday
      ? `<button class="btn" disabled>${t('dash.graceUsed')}</button>`
      : ''

  return `<div class="panel">
    <h1>${t('dash.title')}</h1>
    <div class="card">
      <div class="kv"><span>${t('dash.today')}</span><span>${t('dash.window', {
        from: fmtClock(st.windowStart),
        to: fmtClock(st.windowEnd),
      })}</span></div>
      <div class="big-num">${t('dash.used', {
        used: fmtMinutes(st.usedSec),
        budget: fmtMinutes(st.budgetSec),
      })}</div>
      <div class="sub">${windowLine} \u00b7 ${win}</div>
      <div class="row">${graceBtn}
        <button class="btn" data-action="freepass">${
          st.freePass ? t('dash.freePassOn') : t('dash.freePass')
        }</button>
      </div>
    </div>
    <div class="card">
      <div class="kv"><span>${t('dash.week')}</span><span>${fmtMinutes(weekTotal)}</span></div>
      <div class="bars">${bars}</div>
    </div>
    <div class="card">
      <div class="kv"><span>${t('dash.sessions')}</span><span></span></div>
      <div class="sessions">${rows}</div>
    </div>
    <div class="row">
      <button class="btn" data-action="settings">${t('dash.settings')}</button>
      <button class="btn" data-action="export">${t('dash.export')}</button>
      <button class="btn" data-action="import">${t('dash.import')}</button>
      <button class="btn primary" data-action="lock">${t('dash.lock')}</button>
    </div>
    <input type="file" id="importFile" accept="application/json,.json" hidden />
  </div>`
}

function renderSettings(): string {
  const s = db.settings
  return `<div class="panel">
    <h1>${t('settings.title')}</h1>
    <div class="card">
      <label>${t('settings.weekday')}
        <input type="number" min="0" max="600" data-setting="weekdayMinutes" value="${s.weekdayMinutes}" />
      </label>
      <label>${t('settings.weekend')}
        <input type="number" min="0" max="600" data-setting="weekendMinutes" value="${s.weekendMinutes}" />
      </label>
    </div>
    <div class="card">
      <label>${t('settings.weekdayWindow')}
        <div class="row">
          <input type="time" data-setting="weekdayStart" value="${s.weekdayStart}" />
          <input type="time" data-setting="weekdayEnd" value="${s.weekdayEnd}" />
        </div>
      </label>
      <label>${t('settings.weekendWindow')}
        <div class="row">
          <input type="time" data-setting="weekendStart" value="${s.weekendStart}" />
          <input type="time" data-setting="weekendEnd" value="${s.weekendEnd}" />
        </div>
      </label>
    </div>
    <div class="card">
      <label>${t('settings.grace')}
        <input type="number" min="0" max="60" data-setting="graceMinutes" value="${s.graceMinutes}" />
      </label>
      <label>${t('settings.graceEnabled')}
        <button class="btn" data-action="toggle-grace">${s.graceEnabled ? 'ON' : 'OFF'}</button>
      </label>
    </div>
    <div class="row">
      <button class="btn" data-action="changepin">${t('settings.pin')}</button>
      <button class="btn" data-action="reset">${t('settings.reset')}</button>
    </div>
    <div class="row">
      <button class="btn primary" data-action="back">${t('settings.back')}</button>
    </div>
  </div>`
}

function render(): void {
  switch (view) {
    case 'kid':
      app.innerHTML = renderKid()
      break
    case 'gate':
      app.innerHTML = renderGate()
      break
    case 'setup':
      app.innerHTML = renderSetup()
      break
    case 'dash':
      app.innerHTML = renderDash()
      wireImport()
      break
    case 'settings':
      app.innerHTML = renderSettings()
      break
  }
}

/** Patches the kid screen in place so a press in progress is never destroyed. */
function tick(): void {
  if (view !== 'kid') return
  const m = kidModel()
  const arc = document.getElementById('arc')
  const remain = document.getElementById('remain')
  const status = document.getElementById('status')
  const action = document.getElementById('action') as HTMLButtonElement | null
  const kid = document.querySelector('.kid')
  if (arc) {
    arc.setAttribute('stroke-dashoffset', m.offset.toFixed(1))
    arc.setAttribute('stroke', m.color)
  }
  if (remain) remain.textContent = m.remain
  if (status) status.textContent = m.status
  if (action) {
    action.textContent = m.action
    action.disabled = m.disabled
    action.dataset.tone = m.tone
  }
  kid?.classList.toggle('exhausted', m.exhausted)
}

// ---------------------------------------------------------------- actions

function toggleSession(): void {
  const st = computeState(nowMs(), db.sessions, db.settings, db.graceUsedDay)
  if (st.running) {
    const stopAt = stopPoint(nowMs(), db.sessions, db.settings, db.graceUsedDay)
    st.running.end = Math.max(st.running.start, Math.min(nowMs(), stopAt))
    persist()
    render()
    return
  }
  if (st.phase === 'exhausted') {
    flash(t('kid.exhausted'))
    render()
    return
  }
  if (!st.windowOpen) {
    flash(st.nextOpen ? t('kid.outside', { time: fmtClock(st.nextOpen) }) : t('kid.closedNow'))
    render()
    return
  }
  db.sessions.push({ id: crypto.randomUUID(), start: nowMs(), end: null, source: 'manual' })
  persist()
  render()
}

/** Closes sessions that ran past the budget or past the window. */
function enforceLimits(): void {
  const st = computeState(nowMs(), db.sessions, db.settings, db.graceUsedDay)
  if (!st.running) return
  const stopAt = stopPoint(nowMs(), db.sessions, db.settings, db.graceUsedDay)
  if (stopAt <= nowMs()) {
    st.running.end = Math.max(st.running.start, stopAt)
    persist()
    render()
  }
}

function keypress(key: string): void {
  if (key === 'del') {
    pinBuf = pinBuf.slice(0, -1)
    gateError = ''
    render()
    return
  }
  if (pinBuf.length >= 4) return
  pinBuf += key
  gateError = ''

  if (pinBuf.length === 4) {
    if (view === 'gate') {
      void verifyPin(db, pinBuf).then((ok) => {
        if (ok) {
          pinBuf = ''
          const act = gateAction
          gateAction = null
          if (act) act()
          else {
            view = 'dash'
            render()
          }
        } else {
          pinBuf = ''
          gateError = t('gate.wrong')
          render()
        }
      })
      return
    }
    if (view === 'setup') {
      if (setupFirst === null) {
        setupFirst = pinBuf
        pinBuf = ''
        render()
      } else if (setupFirst === pinBuf) {
        const pin = pinBuf
        setupFirst = null
        pinBuf = ''
        void setPin(db, pin).then(() => {
          persist()
          view = 'dash'
          render()
        })
      } else {
        setupFirst = null
        pinBuf = ''
        gateError = t('gate.mismatch')
        render()
      }
      return
    }
  }
  render()
}

function exportData(): void {
  const blob = new Blob([toExport(db)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `cartoon-time-${dayKey(nowMs())}.json`
  document.body.appendChild(a)
  a.click()
  setTimeout(() => {
    URL.revokeObjectURL(a.href)
    a.remove()
  }, 1000)
}

function wireImport(): void {
  const input = document.getElementById('importFile') as HTMLInputElement | null
  if (!input) return
  input.addEventListener('change', () => {
    const file = input.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const next = fromExport(String(reader.result))
        next.pin = db.pin // the PIN is device-local and never travels in a file
        db = next
        persist()
        render()
      } catch {
        flash(t('dash.import'))
        render()
      }
    }
    reader.readAsText(file)
  })
}

function handleAction(action: string): void {
  switch (action) {
    case 'toggle':
      toggleSession()
      break
    case 'gate-cancel':
      closeGate()
      break
    case 'setup-cancel': {
      pinBuf = ''
      setupFirst = null
      gateError = ''
      view = db.pin ? 'kid' : 'setup'
      render()
      break
    }
    case 'grace':
      db.graceUsedDay = grantGrace(db.graceUsedDay, nowMs(), db.settings)
      persist()
      render()
      break
    case 'freepass': {
      const key = dayKey(nowMs())
      db.settings.freePassDay = db.settings.freePassDay === key ? null : key
      persist()
      render()
      break
    }
    case 'settings':
      view = 'settings'
      render()
      break
    case 'back':
      view = 'dash'
      render()
      break
    case 'lock':
      view = 'kid'
      render()
      break
    case 'export':
      exportData()
      break
    case 'import':
      ;(document.getElementById('importFile') as HTMLInputElement | null)?.click()
      break
    case 'changepin':
      openGate(() => {
        setupFirst = null
        pinBuf = ''
        view = 'setup'
        render()
      })
      break
    case 'reset':
      if (confirm(t('settings.resetConfirm'))) {
        db.sessions = []
        db.graceUsedDay = null
        db.settings.freePassDay = null
        persist()
        render()
      }
      break
    case 'toggle-grace':
      db.settings.graceEnabled = !db.settings.graceEnabled
      persist()
      render()
      break
  }
}

// ---------------------------------------------------------------- wiring

app.addEventListener('click', (e) => {
  const target = e.target as HTMLElement
  const key = target.closest('[data-key]') as HTMLElement | null
  if (key) {
    keypress(key.dataset.key ?? '')
    return
  }
  const el = target.closest('[data-action]') as HTMLElement | null
  if (el) handleAction(el.dataset.action ?? '')
})

app.addEventListener('change', (e) => {
  const el = e.target as HTMLInputElement
  const key = el.dataset.setting
  if (!key) return
  const s = db.settings as unknown as Record<string, unknown>
  if (el.type === 'number') {
    const n = Number(el.value)
    if (Number.isFinite(n)) s[key] = Math.max(0, Math.min(600, Math.round(n)))
  } else {
    s[key] = el.value
  }
  persist()
})

app.addEventListener('pointerdown', (e) => {
  const ring = (e.target as HTMLElement).closest('#ring')
  if (!ring || view !== 'kid') return
  window.clearTimeout(holdTimer)
  holdTimer = window.setTimeout(() => {
    holdTimer = 0
    openGate(() => {
      view = 'dash'
      render()
    })
  }, 900)
})

const cancelHold = () => {
  if (holdTimer) {
    window.clearTimeout(holdTimer)
    holdTimer = 0
  }
}
app.addEventListener('pointerup', cancelHold)
app.addEventListener('pointercancel', cancelHold)
app.addEventListener('pointerleave', cancelHold)
app.addEventListener('contextmenu', (e) => e.preventDefault())

// ---------------------------------------------------------------- boot

sanitize()
persist()
render()
window.setInterval(() => {
  enforceLimits()
  tick()
}, 500)

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('./sw.js').catch(() => {})
  })
}
