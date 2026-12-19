// Named end-of-countdown sounds. A browser page cannot reach the device's OS
// sound library, so each entry is a tiny Web Audio synth — offline, no assets.

export type SoundId = 'none' | 'beep' | 'double' | 'chime' | 'bell' | 'buzzer'

type Note = {
  freq: number
  at: number
  dur: number
  type: OscillatorType
  gain: number
}

const NOTES: Record<Exclude<SoundId, 'none'>, Note[]> = {
  beep: [{ freq: 880, at: 0, dur: 0.2, type: 'sine', gain: 0.5 }],
  double: [
    { freq: 880, at: 0, dur: 0.16, type: 'sine', gain: 0.5 },
    { freq: 880, at: 0.24, dur: 0.16, type: 'sine', gain: 0.5 },
  ],
  chime: [
    { freq: 1046.5, at: 0, dur: 0.45, type: 'sine', gain: 0.45 },
    { freq: 784, at: 0.2, dur: 0.55, type: 'sine', gain: 0.4 },
  ],
  bell: [
    { freq: 880, at: 0, dur: 0.9, type: 'sine', gain: 0.4 },
    { freq: 1760, at: 0, dur: 0.5, type: 'sine', gain: 0.12 },
    { freq: 2637, at: 0, dur: 0.25, type: 'sine', gain: 0.06 },
  ],
  buzzer: [
    { freq: 220, at: 0, dur: 0.18, type: 'square', gain: 0.16 },
    { freq: 220, at: 0.26, dur: 0.18, type: 'square', gain: 0.16 },
    { freq: 220, at: 0.52, dur: 0.18, type: 'square', gain: 0.16 },
  ],
}

/** Sound ids in the order the settings dropdown shows them. */
export const SOUND_IDS: SoundId[] = ['none', 'beep', 'double', 'chime', 'bell', 'buzzer']

export const isSoundId = (v: unknown): v is SoundId =>
  typeof v === 'string' && SOUND_IDS.includes(v as SoundId)

let ctx: AudioContext | null = null

function context(): AudioContext | null {
  if (ctx) return ctx
  const g = globalThis as {
    AudioContext?: typeof AudioContext
    webkitAudioContext?: typeof AudioContext
  }
  const Ctor = g.AudioContext ?? g.webkitAudioContext
  if (!Ctor) return null
  ctx = new Ctor()
  return ctx
}

/** Browsers gate audio behind a user gesture: call this on the first tap. */
export function primeAudio(): void {
  const c = context()
  if (c && c.state === 'suspended') void c.resume().catch(() => {})
}

/** Plays the named sound, or nothing for 'none' and unknown ids. */
export function playSound(id: string): void {
  if (id === 'none' || !isSoundId(id)) return
  // 'none' is rejected above, so the cast only drops it from the key type.
  const notes = NOTES[id as Exclude<SoundId, 'none'>]
  const c = context()
  if (!c) return
  primeAudio()
  const now = c.currentTime
  for (const n of notes) {
    const osc = c.createOscillator()
    const gain = c.createGain()
    osc.type = n.type
    osc.frequency.value = n.freq
    const t0 = now + n.at
    const t1 = t0 + n.dur
    gain.gain.setValueAtTime(0.0001, t0)
    gain.gain.exponentialRampToValueAtTime(n.gain, t0 + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.0001, t1)
    osc.connect(gain).connect(c.destination)
    osc.start(t0)
    osc.stop(t1 + 0.02)
  }
}
