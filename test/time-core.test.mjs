import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  advanceTimeline,
  createTimelineState,
  formatDuration,
  formatOffset,
  formatStamp,
  localParts,
  normalizeLocale,
  renderNotice,
  resolveTimeZone,
  zoneOffsetMinutes,
} from '../lib/time-core.js'

test('formatDuration renders zh durations at every scale', () => {
  assert.equal(formatDuration(0, 'zh'), '不到 1 秒')
  assert.equal(formatDuration(999, 'zh'), '不到 1 秒')
  assert.equal(formatDuration(12_000, 'zh'), '12 秒')
  assert.equal(formatDuration(138_000, 'zh'), '2 分 18 秒')
  assert.equal(formatDuration(120_000, 'zh'), '2 分')
  assert.equal(formatDuration(3_900_000, 'zh'), '1 小时 5 分')
  assert.equal(formatDuration(90_000_000, 'zh'), '1 天 1 小时')
})

test('formatDuration renders en durations and clamps nonsense', () => {
  assert.equal(formatDuration(500, 'en'), 'under 1 s')
  assert.equal(formatDuration(45_000, 'en'), '45 s')
  assert.equal(formatDuration(138_000, 'en'), '2 min 18 s')
  assert.equal(formatDuration(-5_000, 'en'), 'under 1 s')
  assert.equal(formatDuration(Number.NaN, 'en'), 'under 1 s')
})

test('formatOffset is signed and zero padded', () => {
  assert.equal(formatOffset(480), '+08:00')
  assert.equal(formatOffset(0), '+00:00')
  assert.equal(formatOffset(-330), '-05:30')
  assert.equal(formatOffset(Number.NaN), '+00:00')
})

test('zoneOffsetMinutes follows the zone, not the process', () => {
  const instant = new Date('2026-12-04T06:32:30Z')
  assert.equal(zoneOffsetMinutes(instant, 'Asia/Shanghai'), 480)
  assert.equal(zoneOffsetMinutes(instant, 'UTC'), 0)
  const invalid = zoneOffsetMinutes(instant, 'Not/AZone')
  assert.equal(invalid, -instant.getTimezoneOffset())
})

test('localParts and formatStamp render zone-local wall time', () => {
  const instant = new Date('2026-12-04T06:32:30Z')
  assert.deepEqual(localParts(instant, 'Asia/Shanghai'), { date: '2026-12-04', time: '14:32:30' })
  assert.equal(formatStamp(instant, 'Asia/Shanghai'), '2026-12-04 14:32:30 +08:00')
  assert.equal(formatStamp(instant, 'Asia/Shanghai', { withOffset: false }), '2026-12-04 14:32:30')
})

test('resolveTimeZone validates and falls back', () => {
  assert.equal(resolveTimeZone('Asia/Shanghai'), 'Asia/Shanghai')
  const fallback = resolveTimeZone('Not/AZone')
  assert.ok(fallback.length > 0)
  assert.notEqual(fallback, 'Not/AZone')
  assert.ok(resolveTimeZone('').length > 0)
})

test('normalizeLocale maps tags to the two renderers', () => {
  assert.equal(normalizeLocale('zh'), 'zh')
  assert.equal(normalizeLocale('zh-CN'), 'zh')
  assert.equal(normalizeLocale('en-US'), 'en')
  assert.equal(normalizeLocale('en'), 'en')
  assert.equal(normalizeLocale('auto'), normalizeLocale(''))
})

test('advanceTimeline: first step only establishes a baseline', () => {
  const first = advanceTimeline(createTimelineState(), { now: 1_000, turn: 1, step: 1, minGapMs: 0 })
  assert.equal(first.notice, null)
  assert.equal(first.state.lastStepAt, 1_000)
  assert.equal(first.state.firstSeenAt, 1_000)
})

test('advanceTimeline: threshold gates the notice', () => {
  let state = advanceTimeline(createTimelineState(), { now: 1_000, turn: 1, step: 1, minGapMs: 60_000 }).state
  const fast = advanceTimeline(state, { now: 2_000, turn: 1, step: 2, minGapMs: 60_000 })
  assert.equal(fast.notice, null)
  state = fast.state
  const slow = advanceTimeline(state, { now: 62_000, turn: 1, step: 3, minGapMs: 60_000 })
  assert.deepEqual(slow.notice, { kind: 'step', gapMs: 60_000, sinceTurnStartMs: 61_000 })
})

test('advanceTimeline: a new turn reports even below the threshold', () => {
  let state = advanceTimeline(createTimelineState(), { now: 1_000, turn: 1, step: 1, minGapMs: 60_000 }).state
  state = advanceTimeline(state, { now: 2_000, turn: 1, step: 2, minGapMs: 60_000 }).state
  const next = advanceTimeline(state, { now: 3_000, turn: 2, step: 1, minGapMs: 60_000 })
  assert.equal(next.notice?.kind, 'turn')
  assert.equal(next.notice?.gapMs, 1_000)
  assert.equal(next.notice?.sinceTurnStartMs, 0)
  assert.equal(next.state.turnStartedAt, 3_000)
})

test('advanceTimeline: one notice per turn and step, off means off, clocks may not go backwards', () => {
  let state = advanceTimeline(createTimelineState(), { now: 1_000, turn: 1, step: 1, minGapMs: 0 }).state
  const once = advanceTimeline(state, { now: 5_000, turn: 1, step: 2, minGapMs: 0 })
  assert.ok(once.notice)
  state = once.state
  assert.equal(advanceTimeline(state, { now: 6_000, turn: 1, step: 2, minGapMs: 0 }).notice, null)
  state = advanceTimeline(state, { now: 7_000, turn: 1, step: 3, minGapMs: 0 }).state
  assert.equal(advanceTimeline(state, { now: 8_000, turn: 1, step: 4, minGapMs: 0, mode: 'off' }).notice, null)
  const backwards = advanceTimeline({ ...createTimelineState(), lastStepAt: 10_000, firstSeenAt: 1_000 }, { now: 9_000, turn: 1, step: 2, minGapMs: 0 })
  assert.equal(backwards.notice?.gapMs, 0)
})

test('renderNotice writes one [clock] line with the elapsed facts', () => {
  const settings = { timeZone: 'Asia/Shanghai', locale: 'zh', includeAbsoluteTime: true }
  const now = new Date('2026-12-04T06:32:30Z').getTime()
  const step = renderNotice({ kind: 'step', gapMs: 138_000, sinceTurnStartMs: 425_000 }, now, settings)
  assert.ok(step.startsWith('[clock] 2026-12-04 14:32:30 +08:00'))
  assert.match(step, /距上一步 2 分 18 秒/u)
  assert.match(step, /本轮已过 7 分 5 秒/u)
  const turn = renderNotice({ kind: 'turn', gapMs: 2_100_000, sinceTurnStartMs: 0 }, now, settings)
  assert.match(turn, /新一轮开始/u)
  assert.match(turn, /距上次活动 35 分/u)
  const bare = renderNotice({ kind: 'step', gapMs: 60_000, sinceTurnStartMs: 0 }, now, { ...settings, includeAbsoluteTime: false })
  assert.ok(bare.startsWith('[clock] 距上一步'))
  assert.doesNotMatch(bare, /2026-12-04/u)
})
