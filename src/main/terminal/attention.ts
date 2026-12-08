// Whether a coding agent is working or waiting for the user, read from its terminal output
// (pure: no Electron, no timers; the caller passes the time).
//
// Agents animate a spinner or a timer while they work and stop writing when they wait for
// an answer, a permission or a new task: output that stops for QUIET_MS means "waiting".
// A bell or a terminal notification (OSC 9 / OSC 777, sent by Codex, Claude Code's
// terminal_bell channel and others) means "waiting" at once, with its text when there is one.

/** Silence after which a working agent is taken as waiting for the user. */
export const QUIET_MS = 5000
/** Output this soon after a key press is its echo, not work. */
export const ECHO_MS = 500
/** Output this soon after a resize (or a notification) is a repaint, not work. */
export const REPAINT_MS = 1500

export type AgentActivityState = 'working' | 'waiting'

const ESC = '\x1b'
const BEL = '\x07'
const MAX_OSC = 4096
/** Longest text kept from an agent's notification (shown on its card and in a notification). */
export const MAX_MESSAGE = 200

/** Bidirectional controls and invisible characters, which could disguise a text. */
function hidden(c: number): boolean {
  return (
    (c >= 0x200b && c <= 0x200f) ||
    (c >= 0x202a && c <= 0x202e) ||
    (c >= 0x2060 && c <= 0x2069) ||
    c === 0xfeff
  )
}

/**
 * One line of plain text, at most `max` characters, or null when nothing is left. Text from a
 * terminal can come from a repository (a file the agent shows): control characters become
 * spaces, bidirectional controls and invisible characters are removed.
 */
export function plainText(text: string, max = MAX_MESSAGE): string | null {
  let out = ''
  for (const ch of text) {
    const c = ch.codePointAt(0)!
    if (c < 0x20 || (c >= 0x7f && c < 0xa0)) out += ' '
    else if (!hidden(c)) out += ch
  }
  const chars = Array.from(out.replace(/\s+/g, ' ').trim())
  if (!chars.length) return null
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('')
}

/** Text of a desktop-notification OSC, or null for any other OSC (title, progress, links…). */
export function oscNotification(body: string): string | null {
  // OSC 9 (iTerm2 / Windows Terminal); "9;<n>;…" are ConEmu commands such as 9;4 progress.
  if (body.startsWith('9;')) {
    const text = body.slice(2)
    return /^\d+(;|$)/.test(text) ? null : plainText(text)
  }
  // OSC 777 (rxvt / VTE): "777;notify;<title>;<body>".
  const m = /^777;notify;([^;]*);?(.*)$/s.exec(body)
  if (m) {
    const parts = [m[1], m[2]].map((s) => plainText(s)).filter((s): s is string => !!s)
    return parts.length ? plainText(parts.join(': ')) : null
  }
  return null
}

/** Finds bells and notification OSCs in a stream whose escape sequences may span chunks. */
export class OscScanner {
  private inOsc = false
  private osc = ''
  /** The previous chunk ended with ESC (inside an OSC: maybe the start of ESC \). */
  private pendingEsc = false

  feed(data: string): { bell: boolean; notifications: string[] } {
    let bell = false
    const notifications: string[] = []
    const end = (): void => {
      const text = oscNotification(this.osc)
      if (text) notifications.push(text)
      this.inOsc = false
      this.osc = ''
    }
    for (let i = 0; i < data.length; i++) {
      const c = data[i]
      if (this.pendingEsc) {
        this.pendingEsc = false
        if (this.inOsc) {
          if (c === '\\') {
            end()
            continue
          }
          // Any other escape aborts the OSC (as terminals do).
          this.inOsc = false
          this.osc = ''
        }
        if (c === ']') {
          this.inOsc = true
          this.osc = ''
          continue
        }
      }
      if (c === ESC) {
        this.pendingEsc = true
      } else if (this.inOsc) {
        if (c === BEL) end()
        else if (this.osc.length < MAX_OSC) this.osc += c
      } else if (c === BEL) {
        bell = true
      }
    }
    return { bell, notifications }
  }
}

/** Only focus reports (CSI I / CSI O), which xterm sends by itself: not the user typing. */
function focusOnly(data: string): boolean {
  return !!data && !data.split(`${ESC}[I`).join('').split(`${ESC}[O`).join('')
}

/** Working / waiting state of one agent terminal. */
export class ActivityTracker {
  state: AgentActivityState = 'working'
  /** Unix ms when the current state began. */
  since: number
  /** Text of the notification the agent sent, if it said why it waits. */
  message: string | null = null
  private lastWork: number
  /** Output before this time is an echo or a repaint. */
  private quietUntil = 0
  private readonly scanner = new OscScanner()

  constructor(now: number) {
    this.since = now
    this.lastWork = now
  }

  /** Returns true when the state changed. */
  output(data: string, now: number): boolean {
    const { bell, notifications } = this.scanner.feed(data)
    if (bell || notifications.length) {
      // The prompt usually repaints right after: that is not work either.
      this.quietUntil = Math.max(this.quietUntil, now + REPAINT_MS)
      const message = notifications[notifications.length - 1] ?? this.message
      const changed = this.state !== 'waiting' || message !== this.message
      if (this.state !== 'waiting') this.since = now
      this.state = 'waiting'
      this.message = message
      return changed
    }
    if (now < this.quietUntil) return false
    this.lastWork = now
    if (this.state === 'working') return false
    this.state = 'working'
    this.since = now
    this.message = null
    return true
  }

  input(data: string, now: number): void {
    if (focusOnly(data)) return
    this.quietUntil = Math.max(this.quietUntil, now + ECHO_MS)
  }

  resize(now: number): void {
    this.quietUntil = Math.max(this.quietUntil, now + REPAINT_MS)
  }

  /** Called regularly: returns true when the agent just went quiet (now waiting). */
  tick(now: number): boolean {
    if (this.state !== 'working' || now - this.lastWork < QUIET_MS) return false
    this.state = 'waiting'
    this.since = this.lastWork
    return true
  }
}
