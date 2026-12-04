/**
 * Pure time arithmetic and step-notice policy for dsh-plugin-clock.
 *
 * Nothing here imports DSH or touches I/O: every function is a deterministic
 * transformation that a bare Node process can exercise, which is what the unit
 * tests rely on.
 *
 * @module dsh-plugin-clock/time-core
 */

/** Milliseconds in a second. */
export const SECOND = 1_000
/** Milliseconds in a minute. */
export const MINUTE = 60 * SECOND
/** Milliseconds in an hour. */
export const HOUR = 60 * MINUTE
/** Milliseconds in a day. */
export const DAY = 24 * HOUR

const ZH = 'zh'
const EN = 'en'

/** System locale when the deployment does not pin one. */
function systemLocale() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale ?? EN
  } catch {
    return EN
  }
}

/**
 * Resolve a configured locale to one of the two renderers.
 *
 * @param value - `'zh'`, `'en'`, `'auto'`, or an `Intl` tag such as `'zh-CN'`.
 * @returns `'zh'` for Chinese, otherwise `'en'`.
 */
export function normalizeLocale(value) {
  if (value === ZH || value === EN) return value
  const tag = typeof value === 'string' ? value.trim() : ''
  const locale = tag.length > 0 && tag !== 'auto' ? tag : systemLocale()
  return typeof locale === 'string' && locale.toLowerCase().startsWith('zh') ? ZH : EN
}

/**
 * Format an elapsed duration for humans and models.
 *
 * @param ms - elapsed milliseconds; negative and non-finite values read as zero.
 * @param locale - renderer from {@link normalizeLocale}.
 * @returns A compact phrase such as `'2 分 18 秒'` or `'2 min 18 s'`.
 */
export function formatDuration(ms, locale = ZH) {
  const value = Number.isFinite(ms) ? Math.max(0, ms) : 0
  if (value < SECOND) return locale === EN ? 'under 1 s' : '不到 1 秒'
  const totalSeconds = Math.floor(value / SECOND)
  if (totalSeconds < 60) return locale === EN ? `${totalSeconds} s` : `${totalSeconds} 秒`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes < 60) {
    return locale === EN ? joinUnits(minutes, 'min', seconds, 's') : joined(minutes, '分', seconds, '秒')
  }
  const hours = Math.floor(minutes / 60)
  const restMinutes = minutes % 60
  if (hours < 24) {
    return locale === EN ? joinUnits(hours, 'h', restMinutes, 'min') : joined(hours, '小时', restMinutes, '分')
  }
  const days = Math.floor(hours / 24)
  const restHours = hours % 24
  return locale === EN ? joinUnits(days, 'd', restHours, 'h') : joined(days, '天', restHours, '小时')
}

/** Render two units, dropping a zero tail. */
function joined(primary, primaryUnit, rest, restUnit) {
  return rest === 0 ? `${primary} ${primaryUnit}` : `${primary} ${primaryUnit} ${rest} ${restUnit}`
}

/** English variant of {@link joined}. */
function joinUnits(primary, primaryUnit, rest, restUnit) {
  return rest === 0 ? `${primary} ${primaryUnit}` : `${primary} ${primaryUnit} ${rest} ${restUnit}`
}

/**
 * Read the UTC offset of one instant in a time zone.
 *
 * Derived from `Intl` wall-clock parts rather than `longOffset` text so that
 * half-hour zones and DST transitions both stay exact.
 *
 * @param date - instant to measure.
 * @param timeZone - IANA zone name.
 * @returns Offset in minutes east of UTC; falls back to the process zone.
 */
export function zoneOffsetMinutes(date, timeZone) {
  const target = date instanceof Date ? date : new Date(date)
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(target)
    const pick = (type) => Number(parts.find((part) => part.type === type)?.value)
    const hour = pick('hour') === 24 ? 0 : pick('hour')
    const asUtc = Date.UTC(pick('year'), pick('month') - 1, pick('day'), hour, pick('minute'), pick('second'))
    return Math.round((asUtc - target.getTime()) / MINUTE)
  } catch {
    return -target.getTimezoneOffset()
  }
}

/**
 * Render a signed UTC offset.
 *
 * @param minutes - offset in minutes east of UTC.
 * @returns `'+08:00'`, `'-05:30'`, `'+00:00'`.
 */
export function formatOffset(minutes) {
  const value = Number.isFinite(minutes) ? Math.trunc(minutes) : 0
  const sign = value < 0 ? '-' : '+'
  const absolute = Math.abs(value)
  return `${sign}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`
}

/**
 * Split one instant into a zone-local date and time.
 *
 * @param date - instant to render.
 * @param timeZone - IANA zone name.
 * @returns `{ date: '2026-12-04', time: '14:32:30' }`.
 */
export function localParts(date, timeZone) {
  const target = date instanceof Date ? date : new Date(date)
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(target)
    const pick = (type) => parts.find((part) => part.type === type)?.value ?? '00'
    const hour = pick('hour') === '24' ? '00' : pick('hour')
    return { date: `${pick('year')}-${pick('month')}-${pick('day')}`, time: `${hour}:${pick('minute')}:${pick('second')}` }
  } catch {
    const pad = (value) => String(value).padStart(2, '0')
    return {
      date: `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}`,
      time: `${pad(target.getHours())}:${pad(target.getMinutes())}:${pad(target.getSeconds())}`,
    }
  }
}

/**
 * Format one instant as `date time +offset` in a zone.
 *
 * @param date - instant to render.
 * @param timeZone - IANA zone name.
 * @param options - `withOffset` defaults to true.
 * @returns A stamp such as `'2026-12-04 14:32:30 +08:00'`.
 */
export function formatStamp(date, timeZone, options = {}) {
  const target = date instanceof Date ? date : new Date(date)
  const local = localParts(target, timeZone)
  const stamp = `${local.date} ${local.time}`
  return options.withOffset === false ? stamp : `${stamp} ${formatOffset(zoneOffsetMinutes(target, timeZone))}`
}

/**
 * Resolve the deployment's time zone, validating a configured value.
 *
 * @param configured - configured IANA name; empty means "follow the system".
 * @returns A usable IANA name, never empty.
 */
export function resolveTimeZone(configured) {
  const candidate = typeof configured === 'string' ? configured.trim() : ''
  const system = systemTimeZone()
  if (candidate.length === 0) return system
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(new Date())
    return candidate
  } catch {
    return system
  }
}

/** Process time zone, with a UTC fallback. */
function systemTimeZone() {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    return typeof zone === 'string' && zone.length > 0 ? zone : 'UTC'
  } catch {
    return 'UTC'
  }
}

/**
 * Create the empty per-agent timeline.
 *
 * @returns A frozen-free state object safe for {@link advanceTimeline}.
 */
export function createTimelineState() {
  return {
    firstSeenAt: null,
    lastStepAt: null,
    turn: null,
    turnStartedAt: null,
    noticeTurn: null,
    noticeStep: null,
  }
}

/**
 * Advance one agent's timeline across a model step and decide whether to notify.
 *
 * Pure: the input state is never mutated. The returned state must replace the
 * stored one even when no notice is emitted, because it carries the new baseline.
 *
 * @param state - previous timeline state.
 * @param input - `now`, `turn`, `step`, `minGapMs` and `mode` (`'tail'` or `'off'`).
 * @returns `{ state, notice }` where notice is null or `{ kind, gapMs, sinceTurnStartMs }`.
 */
export function advanceTimeline(state, input) {
  const now = Number.isFinite(input?.now) ? input.now : Date.now()
  const turn = Number.isFinite(input?.turn) ? input.turn : null
  const step = Number.isFinite(input?.step) ? input.step : null
  const minGapMs = Number.isFinite(input?.minGapMs) ? Math.max(0, input.minGapMs) : MINUTE
  const mode = input?.mode === 'off' ? 'off' : 'tail'

  const base = state && typeof state === 'object' ? state : createTimelineState()
  const next = { ...base }
  const previousStepAt = next.lastStepAt
  const previousTurn = next.turn

  if (next.firstSeenAt === null) next.firstSeenAt = now
  const newTurn = previousTurn !== null && turn !== null && turn !== previousTurn
  if (newTurn || next.turnStartedAt === null) next.turnStartedAt = now
  next.turn = turn
  next.lastStepAt = now

  if (previousStepAt === null || mode === 'off') return { state: next, notice: null }
  if (turn !== null && step !== null && next.noticeTurn === turn && next.noticeStep === step) {
    return { state: next, notice: null }
  }

  const gapMs = Math.max(0, now - previousStepAt)
  if (!newTurn && gapMs < minGapMs) return { state: next, notice: null }

  const sinceTurnStartMs = next.turnStartedAt === null ? 0 : Math.max(0, now - next.turnStartedAt)
  next.noticeTurn = turn
  next.noticeStep = step
  return { state: next, notice: { kind: newTurn ? 'turn' : 'step', gapMs, sinceTurnStartMs } }
}

/**
 * Render one step notice as the single line appended to the model history.
 *
 * @param notice - value produced by {@link advanceTimeline}.
 * @param now - instant the notice describes.
 * @param settings - `{ timeZone, locale, includeAbsoluteTime }`.
 * @returns Text beginning with `[clock]`.
 */
export function renderNotice(notice, now, settings = {}) {
  const locale = normalizeLocale(settings.locale)
  const timeZone = resolveTimeZone(settings.timeZone)
  const segments = []
  if (settings.includeAbsoluteTime !== false) segments.push(formatStamp(new Date(now), timeZone))
  if (notice.kind === 'turn') {
    segments.push(locale === ZH
      ? `新一轮开始，距上次活动 ${formatDuration(notice.gapMs, locale)}`
      : `new turn, ${formatDuration(notice.gapMs, locale)} since the last activity`)
  } else {
    segments.push(locale === ZH
      ? `距上一步 ${formatDuration(notice.gapMs, locale)}`
      : `${formatDuration(notice.gapMs, locale)} since the previous step`)
    if (notice.sinceTurnStartMs > 0) {
      segments.push(locale === ZH
        ? `本轮已过 ${formatDuration(notice.sinceTurnStartMs, locale)}`
        : `${formatDuration(notice.sinceTurnStartMs, locale)} into this turn`)
    }
  }
  return `[clock] ${segments.join(' · ')}`
}
