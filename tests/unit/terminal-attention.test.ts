import { describe, expect, it } from 'vitest'
import {
  ActivityTracker,
  ECHO_MS,
  MAX_MESSAGE,
  OscScanner,
  oscNotification,
  plainText,
  QUIET_MS,
  REPAINT_MS
} from '../../src/main/terminal/attention'

describe('plainText', () => {
  it('keeps one line of plain text', () => {
    expect(plainText('  Allow\r\nwriting\tthe   file?  ')).toBe('Allow writing the file?')
  })

  it('removes control, bidirectional and invisible characters', () => {
    expect(plainText('a\x1b[31mb\x00c\x9bd')).toBe('a [31mb c d')
    expect(plainText('invoice‮fdp.exe​﻿')).toBe('invoicefdp.exe')
    expect(plainText('⁦isolated⁩ text')).toBe('isolated text')
  })

  it('cuts a long text without splitting a character', () => {
    const text = plainText('😀'.repeat(MAX_MESSAGE + 50))!
    expect(Array.from(text)).toHaveLength(MAX_MESSAGE)
    expect(text.endsWith('😀…')).toBe(true)
    expect(plainText('word '.repeat(10), 12)).toBe('word word w…')
  })

  it('returns null when nothing is left', () => {
    expect(plainText(' ​\x07\r\n ')).toBeNull()
  })
})

describe('oscNotification', () => {
  it('gives plain text, whatever the agent prints', () => {
    expect(oscNotification('9;Line one\nLine two‮')).toBe('Line one Line two')
    expect(oscNotification('9;' + 'x'.repeat(1000))).toHaveLength(MAX_MESSAGE)
    expect(oscNotification('777;notify;​;\x01')).toBeNull()
  })

  it('reads OSC 9 and OSC 777 notifications', () => {
    expect(oscNotification('9;Claude needs your permission')).toBe('Claude needs your permission')
    expect(oscNotification('777;notify;Codex;Approval requested')).toBe('Codex: Approval requested')
    expect(oscNotification('777;notify;Done;')).toBe('Done')
  })

  it('ignores progress, titles and other sequences', () => {
    expect(oscNotification('9;4;1;50')).toBeNull()
    expect(oscNotification('9;9;C:\\repo')).toBeNull()
    expect(oscNotification('0;window title')).toBeNull()
    expect(oscNotification('8;;https://example.com')).toBeNull()
    expect(oscNotification('9;')).toBeNull()
  })
})

describe('OscScanner', () => {
  it('finds a bell outside escape sequences only', () => {
    const s = new OscScanner()
    expect(s.feed('\x1b]0;title\x07text').bell).toBe(false)
    expect(s.feed('ding\x07').bell).toBe(true)
  })

  it('reads notifications ended by BEL or ST, across chunks', () => {
    const s = new OscScanner()
    expect(s.feed('a\x1b]9;Wai').notifications).toEqual([])
    expect(s.feed('ting\x1b')).toEqual({ bell: false, notifications: [] })
    expect(s.feed('\\b')).toEqual({ bell: false, notifications: ['Waiting'] })
    expect(s.feed('\x1b]777;notify;T;B\x07')).toEqual({ bell: false, notifications: ['T: B'] })
  })

  it('drops an OSC cut by another escape sequence', () => {
    const s = new OscScanner()
    expect(s.feed('\x1b]9;half\x1b[2Jrest\x07')).toEqual({ bell: true, notifications: [] })
  })
})

describe('ActivityTracker', () => {
  it('waits once the output stops, works again when it resumes', () => {
    const t = new ActivityTracker(0)
    expect(t.output('spinner', 100)).toBe(false)
    expect(t.tick(100 + QUIET_MS - 1)).toBe(false)
    expect(t.tick(100 + QUIET_MS)).toBe(true)
    expect(t.state).toBe('waiting')
    expect(t.since).toBe(100)
    expect(t.tick(100 + QUIET_MS * 2)).toBe(false)
    expect(t.output('working again', 20_000)).toBe(true)
    expect(t.state).toBe('working')
  })

  it('does not take key echoes or repaints for work', () => {
    const t = new ActivityTracker(0)
    t.tick(QUIET_MS)
    expect(t.state).toBe('waiting')
    t.input('y', 10_000)
    expect(t.output('y', 10_000 + ECHO_MS - 1)).toBe(false)
    t.resize(11_000)
    expect(t.output('repaint', 11_000 + REPAINT_MS - 1)).toBe(false)
    expect(t.state).toBe('waiting')
    expect(t.output('thinking…', 11_000 + REPAINT_MS)).toBe(true)
  })

  it('ignores focus reports as input', () => {
    const t = new ActivityTracker(0)
    t.tick(QUIET_MS)
    t.input('\x1b[I', 10_000)
    expect(t.output('x', 10_001)).toBe(true)
  })

  it('waits at once on a bell or a notification, with its text', () => {
    const t = new ActivityTracker(0)
    expect(t.output('\x1b]9;Permission needed\x07', 50)).toBe(true)
    expect(t.state).toBe('waiting')
    expect(t.message).toBe('Permission needed')
    // The prompt repainting right after does not count as work.
    expect(t.output('prompt', 60)).toBe(false)
    expect(t.output('working', 50 + REPAINT_MS)).toBe(true)
    expect(t.message).toBeNull()
    expect(t.output('\x07', 5000)).toBe(true)
    expect(t.message).toBeNull()
  })
})
