import './styles.css'
import {
  computeState,
  dayStartOf,
  dayKey,
  daySummaries,
  isValidPeriod,
  newPeriod,
  normalizePeriods,
  spansForDay,
  usageForSpan,
  stopPoint,
  grantGrace,
  type Period,
  type State,
} from './domain'
import { load, save, verifyPin, setPin, toExport, fromExport } from './store'
import type { DB } from './store'
import { t, fmtRemaining, fmtClock, fmtMinutes, fmtSessionLen } from './i18n'
import { playSound, primeAudio, SOUND_IDS } from './sounds'

const app = document.getElementById('app')!
const DAY = 86_400_000

type View = 'kid' | 'setup' | 'gate' | 'dash' | 'settings'
type Kind = 'weekday' | 'weekend'

let db: DB = load()
let view: View = db.pin ? 'kid' : 'setup'
let pinBuf = ''
let setupFirst: string | null = null
let gateError = ''
let gateAction: (() => void) | null = null
let flashText = ''
let flashUntil = 0
let holdTimer = 0
let holdPointer: number | null = null
let holdStartedAt = 0

/** Long-press length for the parent gate. Releasing after HOLD_FORGIVE still counts. */
const HOLD_MS = 900
const HOLD_FORGIVE = 0.7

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

const state = (): State => computeState(nowMs(), db.sessions, db.settings, db.grace)

const graceBonus = (periodId: string, todayKey: string): number =>
  db.grace && db.grace.day === todayKey && db.grace.periodId === periodId
    ? db.settings.graceMinutes * 60
    : 0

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
  const st = state()
  const running = !!st.running
  let frac = st.budgetSec > 0 ? Math.max(0, Math.min(1, st.remainingSec / st.budgetSec)) : 0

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
      break
    case 'exhausted':
      remain = '0:00'
      status = st.nextOpen ? t('kid.exhaustedNext', { time: fmtClock(st.nextOpen) }) : t('kid.exhausted')
      action = t('kid.start')
      disabled = true
      tone = 'idle'
      exhausted = true
      break
    case 'outside':
      // Show the budget the next window carries, with the ring at rest.
      remain = st.nextOpen ? fmtRemaining(st.nextBudgetSec) : '\u2014'
      status = st.nextOpen ? t('kid.outside', { time: fmtClock(st.nextOpen) }) : t('kid.noWindows')
      disabled = true
      tone = 'idle'
      frac = 1
      break
    case 'running':
      status = st.capMinutes ? t('kid.capped', { min: st.capMinutes }) : t('kid.running')
      break
    case 'warning':
      status = t('kid.warning')
      break
  }

  if (flashUntil > nowMs() && flashText) status = flashText

  const color =
    st.phase === 'exhausted' || st.phase === 'outside'
      ? '#8a98ab'
      : st.remainingSec <= 0
        ? '#ef4444'
        : st.remainingSec <= 300
          ? '#f59e0b'
          : '#22c55e'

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
  const title = setupFirst === null ? t('gate.newPin') : t('gate.confirmPin')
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
  const st = state()
  const s = db.settings
  const todayKey = dayKey(now)
  const spans = spansForDay(dayStartOf(now), s)

  const weekStarts: number[] = []
  for (let i = 6; i >= 0; i--) weekStarts.push(dayStartOf(dayStartOf(now) - i * DAY))
  const week = daySummaries(weekStarts, db.sessions, s, now)
  const max = Math.max(...week.map((d) => d.budgetSec), 1)
  const weekTotal = week.reduce((sum, d) => sum + d.usedSec, 0)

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

  // Per-window usage: budgets are independent, so each window gets its own line.
  const winRows = spans
    .map((sp) => {
      const used = usageForSpan(sp, db.sessions, now)
      const budget = sp.period.minutes * 60 + graceBonus(sp.period.id, todayKey)
      const isActive = now >= sp.start && now < sp.end
      const done = used >= budget
      return `<div class="wrow${isActive ? ' active' : ''}">
        <b>${fmtClock(sp.start)}\u2013${fmtClock(sp.end)}</b>
        <span class="${done ? 'over' : ''}">${fmtMinutes(used)} / ${fmtMinutes(budget)}</span>
        ${isActive ? `<em>${t('dash.now')}</em>` : '<em></em>'}
      </div>`
    })
    .join('')

  const totalUsed = spans.reduce((sum, sp) => sum + usageForSpan(sp, db.sessions, now), 0)
  const totalBudget = spans.reduce(
    (sum, sp) => sum + sp.period.minutes * 60 + graceBonus(sp.period.id, todayKey),
    0,
  )

  const todays = db.sessions.filter((x) => dayKey(x.start) === todayKey).sort((a, b) => b.start - a.start)
  const rows = todays.length
    ? todays
        .map((x) => {
          const end = x.end ?? now
          const len = fmtSessionLen((end - x.start) / 1000)
          return `<div class="session"><b>${fmtClock(x.start)}\u2013${
            x.end ? fmtClock(x.end) : t('kid.running')
          }</b><span>${len} \u00b7 ${t(
            x.source === 'grace' ? 'dash.source.grace' : 'dash.source.manual',
          )}</span></div>`
        })
        .join('')
    : `<div class="session"><span>${t('dash.noSessions')}</span></div>`

  const windowLine = st.freePass
    ? t('dash.freePassOn')
    : st.windowOpen
      ? t('dash.windowOpen')
      : t('dash.windowClosed')

  const graceBtn = st.graceAvailable
    ? `<button class="btn primary" data-action="grace">${t('dash.grace', { min: s.graceMinutes })}</button>`
    : st.graceUsedToday
      ? `<button class="btn" disabled>${t('dash.graceUsed')}</button>`
      : ''

  // Hand-over control: start a session shorter than the window allows.
  const startable = st.windowOpen && st.remainingSec > 0 && !st.running
  const chip = (min: number | null) =>
    `<button class="btn${min === null ? '' : ' primary'}" data-action="start-short"${
      min === null ? '' : ` data-min="${min}"`
    } ${startable ? '' : 'disabled'}>${
      min === null ? t('dash.fullWindow') : t('dash.chipMin', { min })
    }</button>`

  return `<div class="panel">
    <h1>${t('dash.title')}</h1>
    <div class="card">
      <div class="kv"><span>${t('dash.today')}</span><span>${windowLine}</span></div>
      <div class="wins">${winRows || `<div class="sub">${t('settings.noWindows')}</div>`}</div>
      <div class="kv total"><span>${t('dash.total')}</span><span>${fmtMinutes(totalUsed)} / ${fmtMinutes(
        totalBudget,
      )}</span></div>
      <div class="row">${graceBtn}
        <button class="btn" data-action="freepass">${
          st.freePass ? t('dash.freePassOn') : t('dash.freePass')
        }</button>
      </div>
    </div>
    <div class="card">
      <div class="kv"><span>${t('dash.startShort')}</span><span>${
        st.running ? t('kid.running') : ''
      }</span></div>
      <div class="row">${chip(5)}${chip(10)}${chip(15)}${chip(null)}</div>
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

function periodEditor(kind: Kind): string {
  const list: Period[] = db.settings[kind]
  const rows = list
    .map((p) => {
      const bad = !isValidPeriod(p)
      return `<div class="period${bad ? ' invalid' : ''}" data-kind="${kind}" data-id="${p.id}">
        <input type="time" data-period="start" value="${p.start}" />
        <input type="time" data-period="end" value="${p.end}" />
        <input type="number" min="0" max="600" data-period="minutes" value="${p.minutes}" />
        <button class="del" data-action="period-remove" data-kind="${kind}" data-id="${p.id}">\u2715</button>
      </div>${bad ? `<div class="warn">${t('settings.invalid')}</div>` : ''}`
    })
    .join('')
  return `<div class="card">
    <div class="kv"><span>${
      kind === 'weekday' ? t('settings.weekdayWindows') : t('settings.weekendWindows')
    }</span><span>${fmtMinutes(
      list.reduce((sum, p) => sum + (isValidPeriod(p) ? p.minutes * 60 : 0), 0),
    )}</span></div>
    ${list.length ? `<div class="period head"><span>${t('settings.from')}</span><span>${t(
      'settings.to',
    )}</span><span>${t('settings.minutes')}</span><span></span></div>` : ''}
    ${rows || `<div class="sub">${t('settings.noWindows')}</div>`}
    <button class="btn" data-action="period-add" data-kind="${kind}">+ ${t('settings.addWindow')}</button>
  </div>`
}

function renderSettings(): string {
  const s = db.settings
  return `<div class="panel">
    <h1>${t('settings.title')}</h1>
    ${periodEditor('weekday')}
    ${periodEditor('weekend')}
    <div class="card">
      <label>${t('settings.grace')}
        <input type="number" min="0" max="60" data-setting="graceMinutes" value="${s.graceMinutes}" />
      </label>
      <label>${t('settings.graceEnabled')}
        <button class="btn" data-action="toggle-grace">${s.graceEnabled ? 'ON' : 'OFF'}</button>
      </label>
      <label>${t('settings.cap')}
        <input type="number" min="0" max="120" data-setting="defaultCapMinutes" value="${s.defaultCapMinutes}" />
      </label>
      <div class="sub">${t('settings.capHint')}</div>
      <label class="check"><input type="checkbox" data-setting="keepAwake" ${
        s.keepAwake ? 'checked' : ''
      } /><span>${t('settings.keepAwake')}</span></label>
      <label>${t('settings.stopSound')}
        <select data-setting="stopSound">${SOUND_IDS.map(
          (id) =>
            `<option value="${id}"${s.stopSound === id ? ' selected' : ''}>${t(`sounds.${id}`)}</option>`,
        ).join('')}</select>
      </label>
      <div class="sub">${t('settings.soundHint')}</div>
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

// ---------------------------------------------------------------- wake lock

/** Minimal local shape of the Wake Lock API (not in every TS lib yet). */
type WakeSentinel = {
  released: boolean
  release: () => Promise<void>
  addEventListener(type: 'release', listener: () => void): void
}

let wakeSentinel: WakeSentinel | null = null

/** Asks the screen not to dim or sleep while a countdown runs, if the setting allows it. */
async function syncWakeLock(): Promise<void> {
  const want =
    db.settings.keepAwake && !!state().running && document.visibilityState === 'visible'
  const nav = navigator as Navigator & {
    wakeLock?: { request: (type: 'screen') => Promise<WakeSentinel> }
  }
  if (want && !wakeSentinel && nav.wakeLock) {
    try {
      const s = await nav.wakeLock.request('screen')
      // The OS can revoke the lock (tab switch, screen off): forget it so we re-ask.
      s.addEventListener('release', () => {
        if (wakeSentinel === s) wakeSentinel = null
      })
      wakeSentinel = s
    } catch {
      wakeSentinel = null
    }
  }
  if (!want && wakeSentinel) {
    const s = wakeSentinel
    wakeSentinel = null
    try {
      await s.release()
    } catch {
      /* already gone */
    }
  }
}

// ---------------------------------------------------------------- actions

function startSession(capMinutes: number | null): void {
  const st = state()
  if (st.running) return
  if (st.phase === 'exhausted') {
    flash(t('kid.exhausted'))
    render()
    return
  }
  if (!st.windowOpen) {
    flash(st.nextOpen ? t('kid.outside', { time: fmtClock(st.nextOpen) }) : t('kid.noWindows'))
    render()
    return
  }
  db.sessions.push({
    id: crypto.randomUUID(),
    start: nowMs(),
    end: null,
    source: 'manual',
    capMinutes: capMinutes && capMinutes > 0 ? capMinutes : null,
  })
  persist()
  view = 'kid'
  void syncWakeLock()
  render()
}

function toggleSession(): void {
  const st = state()
  if (st.running) {
    const stopAt = stopPoint(nowMs(), db.sessions, db.settings, db.grace)
    st.running.end = Math.max(st.running.start, Math.min(nowMs(), stopAt))
    persist()
    playSound(db.settings.stopSound)
    void syncWakeLock()
    render()
    return
  }
  startSession(db.settings.defaultCapMinutes > 0 ? db.settings.defaultCapMinutes : null)
}

/** Closes sessions that ran past their window's budget or past the window itself. */
function enforceLimits(): void {
  const st = state()
  if (!st.running) return
  const stopAt = stopPoint(nowMs(), db.sessions, db.settings, db.grace)
  if (stopAt <= nowMs()) {
    st.running.end = Math.max(st.running.start, stopAt)
    persist()
    playSound(db.settings.stopSound)
    void syncWakeLock()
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

function addPeriod(kind: Kind): void {
  const list = db.settings[kind]
  const last = list[list.length - 1]
  const start = last ? last.end : '16:00'
  const [h, m] = start.split(':').map(Number)
  const endMinutes = Math.min(23 * 60 + 59, h * 60 + m + 60)
  const end = `${String(Math.floor(endMinutes / 60)).padStart(2, '0')}:${String(
    endMinutes % 60,
  ).padStart(2, '0')}`
  list.push(newPeriod(start, end, 30))
  db.settings[kind] = normalizePeriods(list)
  persist()
  render()
}

function handleAction(action: string, el: HTMLElement): void {
  switch (action) {
    case 'toggle':
      toggleSession()
      break
    case 'gate-cancel':
      closeGate()
      break
    case 'setup-cancel':
      pinBuf = ''
      setupFirst = null
      gateError = ''
      view = db.pin ? 'kid' : 'setup'
      render()
      break
    case 'grace':
      db.grace = grantGrace(db.grace, nowMs(), db.settings)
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
    case 'period-add':
      addPeriod((el.dataset.kind as Kind) ?? 'weekday')
      break
    case 'period-remove': {
      const kind = (el.dataset.kind as Kind) ?? 'weekday'
      const id = el.dataset.id
      db.settings[kind] = db.settings[kind].filter((p) => p.id !== id)
      persist()
      render()
      break
    }
    case 'start-short':
      startSession(el.dataset.min ? Number(el.dataset.min) : null)
      break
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
        db.grace = null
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
  if (el) handleAction(el.dataset.action ?? '', el)
})

app.addEventListener('change', (e) => {
  const el = e.target as HTMLInputElement

  const row = el.closest('.period') as HTMLElement | null
  if (row) {
    const kind = (row.dataset.kind as Kind) ?? 'weekday'
    const id = row.dataset.id
    const target = db.settings[kind].find((p) => p.id === id)
    const field = el.dataset.period
    if (target && field) {
      if (field === 'minutes') {
        const n = Number(el.value)
        target.minutes = Number.isFinite(n) ? Math.max(0, Math.min(600, Math.round(n))) : 0
      } else if (field === 'start' || field === 'end') {
        target[field] = el.value
      }
      db.settings[kind] = normalizePeriods(db.settings[kind])
      persist()
      render()
    }
    return
  }

  const key = el.dataset.setting
  if (!key) return
  if (el instanceof HTMLSelectElement) {
    ;(db.settings as unknown as Record<string, string>)[key] = el.value
    if (key === 'stopSound') playSound(el.value) // the parent hears what they picked
  } else if (el.type === 'checkbox') {
    ;(db.settings as unknown as Record<string, boolean>)[key] = el.checked
  } else if (el.type === 'number') {
    const n = Number(el.value)
    if (Number.isFinite(n)) {
      const s = db.settings as unknown as Record<string, number>
      s[key] = Math.max(0, Math.min(600, Math.round(n)))
    }
  }
  persist()
  void syncWakeLock()
})

const ringEl = () => document.getElementById('ring')

function fireHold(): void {
  window.clearTimeout(holdTimer)
  holdTimer = 0
  holdPointer = null
  ringEl()?.classList.remove('holding')
  openGate(() => {
    view = 'dash'
    render()
  })
}

app.addEventListener('pointerdown', (e) => {
  const ring = (e.target as HTMLElement).closest('#ring')
  if (!ring || view !== 'kid') return
  // Keep the press alive: no scroll hijack, no text-selection callout on iOS.
  e.preventDefault()
  window.clearTimeout(holdTimer)
  holdPointer = e.pointerId
  holdStartedAt = nowMs()
  ring.classList.add('holding')
  try {
    ;(ring as HTMLElement).setPointerCapture(e.pointerId)
  } catch {
    /* synthetic events have no capture */
  }
  holdTimer = window.setTimeout(() => {
    holdTimer = 0
    fireHold()
  }, HOLD_MS)
})

/** Cancels only on a real release or a system gesture — never because the finger drifted
 *  off the ring, left the element, or reached the screen edge. */
function cancelHold(e?: PointerEvent): void {
  if (e && holdPointer !== null && e.pointerId !== holdPointer) return
  window.clearTimeout(holdTimer)
  holdTimer = 0
  holdPointer = null
  ringEl()?.classList.remove('holding')
}

app.addEventListener('pointerup', (e) => {
  if (holdPointer === null || e.pointerId !== holdPointer) return
  // A release in the last third of the hold counts: fingers slide off the glass.
  if (holdTimer && nowMs() - holdStartedAt >= HOLD_MS * HOLD_FORGIVE) {
    fireHold()
    return
  }
  cancelHold(e)
})

app.addEventListener('pointercancel', cancelHold)
app.addEventListener('contextmenu', (e) => e.preventDefault())

// ---------------------------------------------------------------- boot

sanitize()
persist()
render()
// Audio needs a user gesture before it can play from a timer later.
window.addEventListener('pointerdown', primeAudio, { once: true })
// The OS drops the wake lock when the tab hides; re-ask when it comes back.
document.addEventListener('visibilitychange', () => {
  void syncWakeLock()
})
window.setInterval(() => {
  enforceLimits()
  tick()
  void syncWakeLock()
}, 500)

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('./sw.js').catch(() => {})
  })
}
