// Tells the user when a coding agent waits for them while GitDesk is in the background:
// a desktop notification (Settings › Agents), the taskbar button flashing (Windows, Linux)
// and the count of waiting agents on the dock / launcher icon (macOS, Linux).

import { app, BrowserWindow, Notification } from 'electron'
import { basename } from 'path'
import { AGENT_LABELS, type AgentActivity } from '../../shared/features/terminal'
import { emit } from '../events'
import { loadState } from '../store'
import { onAgentActivity } from './pty'

/** The notification shown for each session (replaced, not stacked). */
const shown = new Map<string, Notification>()
/**
 * Whether GitDesk made the taskbar button flash. Only then is it stopped on focus: stopping it
 * (FlashWindowEx on Windows) makes the page lose pointer capture, which would cut short a drag
 * (a column, a splitter) started by the click that focused the window.
 */
let flashing = false

function mainWindow(): BrowserWindow | null {
  return BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) ?? null
}

function showSession(sessionId: string): void {
  const win = mainWindow()
  if (win) {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  emit('agents:show', { sessionId })
}

function firstLine(text: string, max = 120): string {
  const line = text.trim().split(/\r?\n/)[0] ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/**
 * Whether the user sees GitDesk: focused, and on screen. Windows can report a minimized window
 * as focused (seen while testing on Windows 11): it is not seen, so it still notifies.
 */
function inView(win: BrowserWindow): boolean {
  return win.isFocused() && win.isVisible() && !win.isMinimized()
}

/** The user sees GitDesk again: the flashing stops and the notifications are taken back. */
function seen(win: BrowserWindow): void {
  if (!inView(win)) return
  if (flashing) {
    flashing = false
    win.flashFrame(false)
  }
  for (const n of shown.values()) n.close()
  shown.clear()
}

const watched = new WeakSet<BrowserWindow>()

/** Restored from the taskbar, a window can get the focus before it is back on screen. */
function watchWindow(win: BrowserWindow): void {
  if (watched.has(win)) return
  watched.add(win)
  win.on('restore', () => seen(win))
  win.on('show', () => seen(win))
}

function notify(activity: AgentActivity): void {
  const state = loadState()
  const session = state.agentSessions.find((s) => s.id === activity.sessionId)
  if (!session) return
  const win = mainWindow()
  if (!win || inView(win)) return
  watchWindow(win)
  if (process.platform !== 'darwin' && !flashing) {
    win.flashFrame(true)
    flashing = true
  }
  if (!state.settings.agentNotifications || !Notification.isSupported()) return
  shown.get(session.id)?.close()
  const n = new Notification({
    title: `${AGENT_LABELS[session.agent]} is waiting for you`,
    body: `${activity.message ?? firstLine(session.task)}\n${basename(session.repo)} · ${session.branch}`,
    silent: false
  })
  n.on('click', () => showSession(session.id))
  n.on('close', () => {
    if (shown.get(session.id) === n) shown.delete(session.id)
  })
  shown.set(session.id, n)
  n.show()
}

let hooked = false

/** Starts watching agent activity (once, at startup). */
export function watchAgentActivity(): void {
  if (hooked) return
  hooked = true
  app.on('browser-window-focus', (_e, win) => seen(win))
  onAgentActivity((changed, all) => {
    app.setBadgeCount(all.filter((a) => a.state === 'waiting').length)
    if (changed?.state === 'waiting') notify(changed)
    else if (changed) shown.get(changed.sessionId)?.close()
  })
}
