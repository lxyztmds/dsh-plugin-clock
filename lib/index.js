/**
 * dsh-plugin-clock — real elapsed-time awareness for DeepSeek Harness.
 *
 * Two mechanisms, one clock:
 *
 * 1. `clock` tool — the model may ask for the exact local time, the zone, and
 *    how long the session / turn / previous step actually took.
 * 2. Step notice — before a model step, when the previous step took at least
 *    `minGapMs`, one `[clock]` line is appended to the model-visible history.
 *    Fast steps stay silent, and nothing rewrites the system prompt, so the
 *    prefix cache is never invalidated by elapsed time.
 *
 * The plugin degrades instead of failing: a missing `agents` service only drops
 * the notices, a failed message constructor only drops that one line, and no
 * error ever fails the model step.
 *
 * @module dsh-plugin-clock
 */

import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  MINUTE,
  advanceTimeline,
  createTimelineState,
  formatOffset,
  localParts,
  normalizeLocale,
  renderNotice,
  resolveTimeZone,
  zoneOffsetMinutes,
} from './time-core.js'
import { clockOutputSchema, makeClockPresentation, makeClockRender } from './format.js'

/** Cordis plugin name; matches the bundle row id. */
export const name = 'clock'

/** This plugin needs the tool registry; agents and systemPrompt stay optional. */
export const inject = ['tools']

/** Tool name used when the deployment does not override it. */
const DEFAULT_TOOL_NAME = 'clock'

/** Default silence threshold: steps faster than this never add a line. */
const DEFAULT_MIN_GAP_MS = 20_000

/** Restart-safe upper bound for the threshold. */
const MAX_MIN_GAP_MS = 60 * MINUTE

/** Tool call budget; the tool does no I/O and cannot block. */
const CALL_TIMEOUT_MS = 5_000

/** Plugin configuration. */
export const Config = z.object({
  toolName: z
    .string()
    .default(DEFAULT_TOOL_NAME)
    .description('模型侧工具名，默认 clock；改名只影响工具调用。'),
  stepNotice: z
    .string()
    .default('tail')
    .description('每步时间提示：tail（阈值触发时在历史尾部追加一行）或 off（只保留工具）。'),
  minGapMs: z
    .number()
    .step(1)
    .min(0)
    .max(MAX_MIN_GAP_MS)
    .default(DEFAULT_MIN_GAP_MS)
    .description('上一步实耗达到该毫秒数才追加 [clock] 行；0 表示每步都追加。'),
  timeZone: z
    .string()
    .default('')
    .description('IANA 时区名（如 Asia/Shanghai）；留空跟随系统，非法值回退系统并告警。'),
  locale: z
    .string()
    .default('auto')
    .description('文案语言：auto / zh / en。'),
  includeAbsoluteTime: z
    .boolean()
    .default(true)
    .description('[clock] 行是否带上绝对时刻；关闭后只报实耗。'),
  guidance: z
    .boolean()
    .default(true)
    .description('是否挂一条常量系统提示，教模型如何解读 [clock] 行。'),
})

/** Model-facing description of the clock tool. */
function toolDescription(toolName) {
  return [
    `Return the exact current local time, timezone and how much real time has elapsed: since this session started, since the current turn began, and since the previous model step.`,
    `Call ${toolName} whenever wall-clock time matters — scheduling, judging how long a build or job just took, deciding whether to wait, or writing a timestamp into a document. Do not estimate the time from the transcript.`,
    'Elapsed values are measured by the clock plugin from real step boundaries; they are not conversation length.',
  ].join(' ')
}

/**
 * Register the tool, the step notice and the standing guidance.
 *
 * @param ctx - plugin context carrying `ctx.tools`.
 * @param config - loader-validated configuration.
 */
export function apply(ctx, config) {
  const settings = normalizeSettings(config)
  const logger = ctx.logger ?? (typeof console === 'undefined' ? undefined : console)
  const timeline = new WeakMap()
  const attached = new WeakSet()
  let fallbackTimeline = createTimelineState()

  const stateOf = (agent) => {
    if (!agent) return fallbackTimeline
    const existing = timeline.get(agent)
    if (existing !== undefined) return existing
    const created = createTimelineState()
    timeline.set(agent, created)
    return created
  }

  const remember = (agent, state) => {
    if (agent) timeline.set(agent, state)
    else fallbackTimeline = state
  }

  const guidanceText = buildGuidance(settings.toolName)

  mountGuidance(ctx, settings, guidanceText, logger)
  mountTimeline(ctx, settings, logger, { attach, attached, timeline, fallback: () => fallbackTimeline })
  ctx.tools.register(buildClockTool(ctx, settings, stateOf, remember, logger))

  /** Attach one agent once: its own `agent/pre-step` listener and its own timeline. */
  function attach(agent) {
    if (!agent || attached.has(agent)) return
    attached.add(agent)
    if (!timeline.has(agent)) timeline.set(agent, createTimelineState())
    const agentCtx = agent.ctx
    if (!agentCtx || typeof agentCtx.on !== 'function') return
    try {
      agentCtx.on('agent/pre-step', async (payload, next) => {
        const decision = await next()
        try {
          return injectStepNotice(decision, payload, agent)
        } catch (error) {
          logger?.warn?.('dsh-plugin-clock: step notice skipped:', error)
          return decision
        }
      })
    } catch (error) {
      logger?.warn?.('dsh-plugin-clock: cannot observe agent steps:', error)
    }
  }

  /** Append at most one `[clock]` user message to an entering step. */
  function injectStepNotice(decision, payload, agent) {
    if (!decision || decision.kind !== 'enter' || !Array.isArray(decision.messages)) return decision
    if (payload?.signal?.aborted === true) return decision
    const now = Date.now()
    const previous = stateOf(agent)
    const { state, notice } = advanceTimeline(previous, {
      now,
      turn: payload?.turn,
      step: payload?.step,
      minGapMs: settings.minGapMs,
      mode: settings.stepNotice,
    })
    remember(agent, state)
    if (notice === null) return decision

    const text = renderNotice(notice, now, settings)
    return appendNotice(agent, payload, decision, text, logger)
  }

  // Listeners registered before the synchronous apply returns, so no agent is
  // missed by an `agent/created` dispatch that lands during startup.
  for (const agent of listAgents(ctx)) attach(agent)
}

/**
 * Register the optional standing guidance as one constant system section.
 *
 * Constant text is deliberate: a clock that rewrites the system prompt every
 * step would invalidate the prefix cache, which costs far more than it buys.
 *
 * @param ctx - plugin context.
 * @param settings - normalized settings.
 * @param text - the constant guidance.
 * @param logger - best-effort logger.
 */
function mountGuidance(ctx, settings, text, logger) {
  if (!settings.guidance) return
  const install = (inner) => {
    try {
      const base = typeof inner.systemPrompt?.getSectionOrder === 'function'
        ? inner.systemPrompt.getSectionOrder('TOOL_BASH')
        : undefined
      const order = Number.isFinite(base) ? base + 100 : 1_300
      inner.effect(() => inner.systemPrompt.section({
        name: 'dsh-plugin-clock:guidance',
        order,
        interpolate: false,
        text: () => text,
      }))
    } catch (error) {
      logger?.warn?.('dsh-plugin-clock: guidance section unavailable:', error)
    }
  }
  try {
    if (typeof ctx.inject === 'function') ctx.inject(['systemPrompt'], install)
    else install(ctx)
  } catch (error) {
    logger?.warn?.('dsh-plugin-clock: guidance skipped:', error)
  }
}

/**
 * Follow the agents service: attach to every agent created after this plugin.
 *
 * @param ctx - plugin context.
 * @param settings - normalized settings (unused today; kept for symmetry).
 * @param logger - best-effort logger.
 * @param deps - attach bookkeeping (unused here; attach lives in apply).
 */
function mountTimeline(ctx, settings, logger, deps) {
  try {
    ctx.on('agent/created', ({ agent } = {}) => {
      deps.attach(agent)
    })
  } catch (error) {
    logger?.warn?.('dsh-plugin-clock: cannot follow agent creation:', error)
  }
}

/** @returns agents currently known to the host, or an empty list. */
function listAgents(ctx) {
  try {
    const service = ctx.get?.('agents')
    if (service === undefined || service === null) return []
    if (typeof service.list !== 'function') return []
    const agents = service.list()
    return Array.isArray(agents) ? agents : []
  } catch {
    return []
  }
}

/**
 * Build the `clock` tool definition over the live per-agent timelines.
 *
 * @param ctx - plugin context.
 * @param settings - normalized settings.
 * @param stateOf - timeline lookup by agent.
 * @param remember - timeline store.
 * @param logger - best-effort logger.
 * @returns A host tool definition.
 */
function buildClockTool(ctx, settings, stateOf, remember, logger) {
  const render = makeClockRender(settings)
  const presentation = makeClockPresentation(settings)
  return defineTool({
    name: settings.toolName,
    description: toolDescription(settings.toolName),
    parameters: {},
    output: {
      schema: clockOutputSchema,
      render,
      presentationMeta: presentation.presentationMeta,
    },
    timeoutMs: CALL_TIMEOUT_MS,
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      const agent = exec?.agent
      const now = Date.now()
      const state = stateOf(agent)
      // Asking the clock is itself an observation point: it refreshes the
      // baseline the next step notice compares against.
      remember(agent, { ...state, lastStepAt: state.lastStepAt ?? now, firstSeenAt: state.firstSeenAt ?? now })
      return buildClockValue(state, now, settings)
    },
    presentCall() {
      return { card: 'generic', title: '查看当前时间', kind: 'read', rawInput: {} }
    },
    presentResult: presentation.presentResult,
  })
}

/**
 * Project one timeline into the tool's canonical value.
 *
 * @param state - the agent's timeline.
 * @param now - measurement instant.
 * @param settings - normalized settings.
 * @returns Canonical clock value matching {@link clockOutputSchema}.
 */
function buildClockValue(state, now, settings) {
  const timeZone = resolveTimeZone(settings.timeZone)
  const date = new Date(now)
  const local = localParts(date, timeZone)
  const utcOffsetMinutes = zoneOffsetMinutes(date, timeZone)
  const value = {
    now: date.toISOString(),
    local: `${local.date} ${local.time}`,
    timezone: timeZone,
    utcOffsetMinutes,
    utcOffset: formatOffset(utcOffsetMinutes),
    epochMs: now,
  }
  if (Number.isFinite(state.firstSeenAt)) value.sessionElapsedMs = Math.max(0, now - state.firstSeenAt)
  if (Number.isFinite(state.turnStartedAt)) value.turnElapsedMs = Math.max(0, now - state.turnStartedAt)
  if (Number.isFinite(state.lastStepAt)) value.sinceLastStepMs = Math.max(0, now - state.lastStepAt)
  if (Number.isFinite(state.turn)) value.turn = state.turn
  return value
}

/**
 * Create the model-visible `[clock]` message and append it to the step batch.
 *
 * @param agent - agent the step belongs to.
 * @param payload - pre-step payload.
 * @param decision - the host's entering decision.
 * @param text - rendered notice.
 * @param logger - best-effort logger.
 * @returns The decision, possibly with one appended message.
 */
async function appendNotice(agent, payload, decision, text, logger) {
  const createUserMessage = await loadUserMessage()
  if (typeof createUserMessage !== 'function') return decision
  try {
    const message = createUserMessage({
      source: {
        kind: 'dsh-plugin-clock:step-tail',
        revision: '1',
        turn: Number.isFinite(payload?.turn) ? payload.turn : undefined,
        step: Number.isFinite(payload?.step) ? payload.step : undefined,
      },
      content: [{ type: 'text', text }],
    })
    return { ...decision, messages: [...decision.messages, message] }
  } catch (error) {
    logger?.warn?.('dsh-plugin-clock: cannot append step notice:', error)
    return decision
  }
}

/** Cached dynamic import; a missing module degrades to "no notices". */
let userMessageLoader

/** @returns the host's `createUserMessage` constructor, or undefined. */
function loadUserMessage() {
  userMessageLoader ??= import('@deepseek-ai/dsh-llm')
    .then((module) => module.createUserMessage)
    .catch(() => undefined)
  return userMessageLoader
}

/**
 * Apply defaults and bounds to loader-validated configuration.
 *
 * @param config - possibly partial configuration.
 * @returns Normalized settings.
 */
export function normalizeSettings(config) {
  const source = config ?? {}
  return {
    toolName: normalizeToolName(source.toolName),
    stepNotice: source.stepNotice === 'off' ? 'off' : 'tail',
    minGapMs: clampInteger(source.minGapMs, 0, MAX_MIN_GAP_MS, DEFAULT_MIN_GAP_MS),
    timeZone: typeof source.timeZone === 'string' ? source.timeZone.trim() : '',
    locale: normalizeLocale(source.locale),
    includeAbsoluteTime: source.includeAbsoluteTime !== false,
    guidance: source.guidance !== false,
  }
}

/** Keep the tool name host-safe. */
function normalizeToolName(value) {
  const candidate = typeof value === 'string' ? value.trim() : ''
  return /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(candidate) ? candidate : DEFAULT_TOOL_NAME
}

/** Clamp a numeric setting to an integer in range. */
function clampInteger(value, min, max, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

/**
 * The constant instruction that teaches the model what `[clock]` means.
 *
 * @param toolName - the configured tool name.
 * @returns Markdown guidance text.
 */
function buildGuidance(toolName) {
  return [
    '## Time awareness',
    '',
    'This deployment carries a clock plugin. A user message that begins with `[clock]` is injected by that plugin, not typed by the user: it states the wall-clock time and how much real time passed between model steps.',
    '',
    '- Trust it. When it says minutes passed, they did, even though the transcript reads as instantaneous.',
    `- Call ${toolName} when you need the exact current time, the timezone, or how long this session or turn has been running.`,
    '- Do not estimate wall-clock time from the number of messages; measure it with the clock.',
  ].join('\n')
}
