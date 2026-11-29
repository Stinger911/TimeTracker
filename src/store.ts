import type { Session, Settings } from './domain'
import { DEFAULT_SETTINGS } from './domain'

export type DB = {
  v: 1
  settings: Settings
  sessions: Session[]
  graceUsedDay: string | null
  pin: { salt: string; hash: string } | null
  createdAt: number
}

const KEY = 'cartoon-time.db.v1'
const KEEP_DAYS = 90

export function blank(): DB {
  return {
    v: 1,
    settings: { ...DEFAULT_SETTINGS },
    sessions: [],
    graceUsedDay: null,
    pin: null,
    createdAt: Date.now(),
  }
}

export function load(): DB {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return blank()
    const db = JSON.parse(raw) as Partial<DB>
    return {
      v: 1,
      settings: { ...DEFAULT_SETTINGS, ...(db.settings ?? {}) },
      sessions: Array.isArray(db.sessions) ? (db.sessions as Session[]) : [],
      graceUsedDay: db.graceUsedDay ?? null,
      pin: db.pin ?? null,
      createdAt: db.createdAt ?? Date.now(),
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
      v: 1,
      exportedAt: new Date().toISOString(),
      settings: db.settings,
      sessions: db.sessions,
      graceUsedDay: db.graceUsedDay,
    },
    null,
    2,
  )
}

export function fromExport(text: string): DB {
  const o = JSON.parse(text) as Partial<DB>
  if (o.v !== 1 || !Array.isArray(o.sessions) || !o.settings) throw new Error('unsupported file')
  const db = blank()
  db.settings = { ...DEFAULT_SETTINGS, ...o.settings }
  db.sessions = o.sessions as Session[]
  db.graceUsedDay = o.graceUsedDay ?? null
  return db
}
