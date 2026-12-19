import type { GraceGrant, Session, Settings } from './domain'
import { DEFAULT_SETTINGS, dayStartOf, isWeekend, normalizePeriods } from './domain'
import { isSoundId } from './sounds'

export type DB = {
  v: 2
  settings: Settings
  sessions: Session[]
  grace: GraceGrant
  pin: { salt: string; hash: string } | null
  createdAt: number
}

const KEY = 'cartoon-time.db.v1'
const KEEP_DAYS = 90

export function blank(): DB {
  return {
    v: 2,
    settings: {
      weekday: DEFAULT_SETTINGS.weekday.map((p) => ({ ...p })),
      weekend: DEFAULT_SETTINGS.weekend.map((p) => ({ ...p })),
      graceMinutes: DEFAULT_SETTINGS.graceMinutes,
      graceEnabled: DEFAULT_SETTINGS.graceEnabled,
      freePassDay: null,
      defaultCapMinutes: DEFAULT_SETTINGS.defaultCapMinutes,
      keepAwake: DEFAULT_SETTINGS.keepAwake,
      stopSound: DEFAULT_SETTINGS.stopSound,
    },
    sessions: [],
    grace: null,
    pin: null,
    createdAt: Date.now(),
  }
}

type LegacySettings = {
  weekdayMinutes?: number
  weekendMinutes?: number
  weekdayStart?: string
  weekdayEnd?: string
  weekendStart?: string
  weekendEnd?: string
  graceMinutes?: number
  graceEnabled?: boolean
  freePassDay?: string | null
}

/** Settings shared by both migration branches; missing fields fall back to defaults. */
function migrateBase(raw: unknown): Pick<Settings, 'graceMinutes' | 'graceEnabled' | 'freePassDay' | 'defaultCapMinutes' | 'keepAwake' | 'stopSound'> {
  const s = (raw ?? {}) as Partial<Settings>
  return {
    graceMinutes: Math.max(0, Number(s.graceMinutes ?? DEFAULT_SETTINGS.graceMinutes)),
    graceEnabled: s.graceEnabled !== false,
    freePassDay: s.freePassDay ?? null,
    defaultCapMinutes: Math.max(0, Math.min(600, Number(s.defaultCapMinutes ?? 0))),
    keepAwake: s.keepAwake !== false,
    stopSound: isSoundId(s.stopSound) ? s.stopSound : DEFAULT_SETTINGS.stopSound,
  }
}

/** v1 stored one window plus one budget per day kind; v2 stores a list per day kind. */
function migrateSettings(raw: unknown): Settings {
  const s = (raw ?? {}) as LegacySettings & Partial<Settings>
  const base = migrateBase(raw)
  if (Array.isArray(s.weekday) || Array.isArray(s.weekend)) {
    return {
      weekday: normalizePeriods(s.weekday),
      weekend: normalizePeriods(s.weekend),
      ...base,
    }
  }
  return {
    weekday: [
      {
        id: 'wd-1',
        start: s.weekdayStart ?? '16:30',
        end: s.weekdayEnd ?? '19:30',
        minutes: Number(s.weekdayMinutes ?? 60),
      },
    ],
    weekend: [
      {
        id: 'we-1',
        start: s.weekendStart ?? '09:00',
        end: s.weekendEnd ?? '19:30',
        minutes: Number(s.weekendMinutes ?? 90),
      },
    ],
    ...base,
  }
}

export function load(): DB {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return blank()
    const parsed = JSON.parse(raw) as Partial<DB> & {
      graceUsedDay?: string | null
      settings?: unknown
    }
    const settings = migrateSettings(parsed.settings)

    let grace: GraceGrant = (parsed.grace as GraceGrant) ?? null
    // v1 knew only that a bonus was used today, not which window it went to.
    if (!grace && parsed.graceUsedDay) {
      const [y, m, d] = parsed.graceUsedDay.split('-').map(Number)
      const ds = y && m && d ? new Date(y, m - 1, d, 12).getTime() : Date.now()
      const list = isWeekend(dayStartOf(ds)) ? settings.weekend : settings.weekday
      grace = { day: parsed.graceUsedDay, periodId: list[0]?.id ?? 'wd-1' }
    }

    return {
      v: 2,
      settings,
      sessions: Array.isArray(parsed.sessions) ? (parsed.sessions as Session[]) : [],
      grace,
      pin: parsed.pin ?? null,
      createdAt: parsed.createdAt ?? Date.now(),
    }
  } catch {
    return blank()
  }
}

export function save(db: DB): void {
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000
  db.sessions = db.sessions.filter((s) => s.end === null || s.start >= cutoff)
  try {
    localStorage.setItem(KEY, JSON.stringify(db))
  } catch {
    /* quota or private mode: the in-memory copy stays usable for this visit */
  }
}

export function erase(): void {
  localStorage.removeItem(KEY)
}

const enc = new TextEncoder()
const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes)
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('')

export async function hashPin(pin: string, salt: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(`${salt}:${pin}`))
  return toHex(new Uint8Array(digest))
}

export function newSalt(): string {
  const b = new Uint8Array(16)
  crypto.getRandomValues(b)
  return toHex(b)
}

export async function setPin(db: DB, pin: string): Promise<void> {
  const salt = newSalt()
  db.pin = { salt, hash: await hashPin(pin, salt) }
}

export async function verifyPin(db: DB, pin: string): Promise<boolean> {
  if (!db.pin) return true
  return (await hashPin(pin, db.pin.salt)) === db.pin.hash
}

/** The PIN hash never leaves the device: exports carry time data only. */
export function toExport(db: DB): string {
  return JSON.stringify(
    {
      v: 2,
      exportedAt: new Date().toISOString(),
      settings: db.settings,
      sessions: db.sessions,
      grace: db.grace,
    },
    null,
    2,
  )
}

export function fromExport(text: string): DB {
  const o = JSON.parse(text) as Partial<DB> & { graceUsedDay?: string | null }
  if (!Array.isArray(o.sessions) || !o.settings) throw new Error('unsupported file')
  const db = blank()
  db.settings = migrateSettings(o.settings)
  db.sessions = o.sessions as Session[]
  db.grace = (o.grace as GraceGrant) ?? null
  return db
}
