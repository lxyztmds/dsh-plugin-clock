/**
 * Model-facing rendering and UI presentation for the `clock` tool.
 *
 * Rendering is pure: the factory captures the deployment settings and returns
 * the `render` / `presentResult` callbacks declared on the tool definition.
 *
 * @module dsh-plugin-clock/format
 */

import { formatDuration, formatOffset, normalizeLocale } from './time-core.js'

/** Canonical output schema of `clock`. */
export const clockOutputSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    now: { type: 'string', required: true },
    local: { type: 'string', required: true },
    timezone: { type: 'string', required: true },
    utcOffsetMinutes: { type: 'integer', required: true },
    utcOffset: { type: 'string', required: true },
    epochMs: { type: 'integer', required: true },
    sessionElapsedMs: { type: 'integer' },
    turnElapsedMs: { type: 'integer' },
    sinceLastStepMs: { type: 'integer' },
    turn: { type: 'integer' },
  },
}

/**
 * Render the canonical `clock` value as one paragraph for the model.
 *
 * @param value - value produced by the tool.
 * @param locale - `'zh'`, `'en'` or `'auto'`.
 * @returns Plain text.
 */
export function renderClockText(value, locale = 'auto') {
  const lang = normalizeLocale(locale)
  const zone = typeof value?.timezone === 'string' ? value.timezone : 'UTC'
  const stamp = typeof value?.local === 'string' ? value.local : String(value?.now ?? '')
  const offset = typeof value?.utcOffset === 'string' ? value.utcOffset : formatOffset(value?.utcOffsetMinutes)

  const clauses = []
  if (Number.isFinite(value?.sessionElapsedMs)) {
    clauses.push(lang === 'zh'
      ? `本会话已进行 ${formatDuration(value.sessionElapsedMs, lang)}`
      : `this session has been running for ${formatDuration(value.sessionElapsedMs, lang)}`)
  }
  if (Number.isFinite(value?.turnElapsedMs)) {
    clauses.push(lang === 'zh'
      ? `本轮已过 ${formatDuration(value.turnElapsedMs, lang)}`
      : `${formatDuration(value.turnElapsedMs, lang)} into the current turn`)
  }
  if (Number.isFinite(value?.sinceLastStepMs)) {
    clauses.push(lang === 'zh'
      ? `距上一模型步骤 ${formatDuration(value.sinceLastStepMs, lang)}`
      : `${formatDuration(value.sinceLastStepMs, lang)} since the previous model step`)
  }

  if (lang === 'zh') {
    const head = `现在是 ${stamp} ${offset}（${zone}）。`
    if (clauses.length === 0) return `${head}插件还没有观测到可比较的步骤基线。`
    return `${head}${clauses.join('；')}。`
  }
  const head = `It is now ${stamp} ${offset} (${zone}).`
  if (clauses.length === 0) return `${head} The plugin has no step baseline to compare against yet.`
  return `${head} ${clauses.join('; ')}.`
}

/**
 * Build the `clock` result renderer.
 *
 * @param settings - deployment settings (only `locale` is read).
 * @returns Pure render callback returning host content blocks.
 */
export function makeClockRender(settings) {
  return (_args, value) => [{ type: 'text', text: renderClockText(value, settings?.locale) }]
}

/**
 * Build the `clock` UI presentation callbacks.
 *
 * @param settings - deployment settings (only `locale` is read).
 * @returns `{ presentationMeta, presentResult }`.
 */
export function makeClockPresentation(settings) {
  const title = (value) => (normalizeLocale(settings?.locale) === 'zh'
    ? `当前时间：${value?.local ?? ''} ${value?.utcOffset ?? ''}`.trim()
    : `Current time: ${value?.local ?? ''} ${value?.utcOffset ?? ''}`.trim())
  return {
    presentationMeta: (_args, value) => ({
      kind: 'clock',
      local: value?.local,
      timezone: value?.timezone,
      utcOffset: value?.utcOffset,
    }),
    presentResult: (_args, result) => {
      if (result?.isError === true) return undefined
      const meta = result?.meta
      if (!meta || typeof meta !== 'object') return undefined
      const value = typeof meta.local === 'string'
        ? { local: meta.local, utcOffset: typeof meta.utcOffset === 'string' ? meta.utcOffset : '' }
        : {}
      return { card: 'generic', kind: 'read', title: title(value) }
    },
  }
}
