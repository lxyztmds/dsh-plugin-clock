import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(HERE)
const STUBS = join(HERE, 'stubs', '@deepseek-ai')
const NM = join(ROOT, 'node_modules')
let installed = false

if (!existsSync(join(NM, '@deepseek-ai'))) {
  mkdirSync(join(NM, '@deepseek-ai'), { recursive: true })
  for (const pkg of ['dsh-tools', 'schemastery', 'dsh-llm']) {
    cpSync(join(STUBS, pkg), join(NM, '@deepseek-ai', pkg), { recursive: true })
  }
  installed = true
}

after(() => {
  if (installed) rmSync(NM, { recursive: true, force: true })
})

const { apply, Config, normalizeSettings } = await import('../lib/index.js')

/** Minimal cordis-shaped context that records what the plugin registers. */
function makeCtx() {
  const handlers = new Map()
  const services = new Map()
  const tools = []
  const sections = []
  const warnings = []
  const ctx = {
    logger: { warn: (...args) => warnings.push(args) },
    get: (name) => services.get(name),
    on: (event, handler) => {
      if (!handlers.has(event)) handlers.set(event, [])
      handlers.get(event).push(handler)
      return () => {}
    },
    effect: (fn) => {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    inject: (_deps, callback) => {
      callback(ctx)
      return () => {}
    },
    tools: { register: (definition) => { tools.push(definition); return () => {} } },
    systemPrompt: {
      section: (options) => { sections.push(options); return () => {} },
      getSectionOrder: () => 1_000,
    },
  }
  return { ctx, handlers, services, tools, sections, warnings }
}

/** Minimal agent: only the pre-step channel is used. */
function makeAgent() {
  const handlers = new Map()
  return {
    handlers,
    ctx: {
      on: (event, handler) => {
        if (!handlers.has(event)) handlers.set(event, [])
        handlers.get(event).push(handler)
        return () => {}
      },
    },
  }
}

/** Run one simulated model step through the registered listener. */
async function runStep(agent, turn, step) {
  const handler = agent.handlers.get('agent/pre-step')?.[0]
  assert.ok(handler, 'agent/pre-step listener registered')
  return handler({ agent, turn, step, signal: new AbortController().signal, messages: [] }, async () => ({ kind: 'enter', messages: [] }))
}

/** Replace Date.now for the duration of a scenario. */
function withClock(start) {
  const real = Date.now
  let now = start
  Date.now = () => now
  return {
    advance: (ms) => { now += ms },
    restore: () => { Date.now = real },
  }
}

test('Config schema exposes the documented defaults', () => {
  const shape = Config.shape
  assert.equal(shape.toolName.meta.default, 'clock')
  assert.equal(shape.stepNotice.meta.default, 'tail')
  assert.equal(shape.minGapMs.meta.default, 20_000)
  assert.equal(shape.locale.meta.default, 'auto')
  assert.equal(shape.guidance.meta.default, true)
})

test('normalizeSettings keeps the tool name safe and bounds the threshold', () => {
  assert.equal(normalizeSettings({ toolName: 'now' }).toolName, 'now')
  assert.equal(normalizeSettings({ toolName: 'bad name!' }).toolName, 'clock')
  assert.equal(normalizeSettings({ minGapMs: -1 }).minGapMs, 0)
  assert.equal(normalizeSettings({ minGapMs: 10 ** 9 }).minGapMs, 3_600_000)
  assert.equal(normalizeSettings({ stepNotice: 'off' }).stepNotice, 'off')
  assert.equal(normalizeSettings({ locale: 'zh-CN' }).locale, 'zh')
})

test('application registers one clock tool and one constant guidance section', () => {
  const box = makeCtx()
  const agent = makeAgent()
  box.services.set('agents', { list: () => [agent] })
  apply(box.ctx, { timeZone: 'Asia/Shanghai', minGapMs: 0 })

  assert.equal(box.tools.length, 1)
  assert.equal(box.tools[0].name, 'clock')
  assert.equal(box.sections.length, 1)
  assert.equal(box.sections[0].name, 'dsh-plugin-clock:guidance')
  const first = box.sections[0].text()
  assert.match(first, /\[clock\]/u)
  assert.equal(box.sections[0].text(), first, 'guidance must stay constant for the prefix cache')
  assert.ok(agent.handlers.get('agent/pre-step')?.length === 1)
  assert.deepEqual(box.warnings, [])
})

test('fast steps stay silent, slow steps append exactly one [clock] message', async () => {
  const clock = withClock(1_000_000)
  try {
    const box = makeCtx()
    const agent = makeAgent()
    box.services.set('agents', { list: () => [agent] })
    apply(box.ctx, { timeZone: 'Asia/Shanghai', minGapMs: 60_000, locale: 'zh' })

    const first = await runStep(agent, 1, 1)
    assert.equal(first.messages.length, 0, 'the first step only sets the baseline')

    clock.advance(5_000)
    const fast = await runStep(agent, 1, 2)
    assert.equal(fast.messages.length, 0, 'a fast step adds nothing')

    clock.advance(90_000)
    const slow = await runStep(agent, 1, 3)
    assert.equal(slow.messages.length, 1)
    const message = slow.messages[0]
    assert.equal(message.role, 'user')
    assert.equal(message.source.kind, 'dsh-plugin-clock:step-tail')
    assert.equal(message.source.turn, 1)
    assert.equal(message.source.step, 3)
    assert.match(message.content[0].text, /^\[clock\] /u)
    assert.match(message.content[0].text, /距上一步 1 分 30 秒/u)

    clock.advance(1_000)
    const again = await runStep(agent, 1, 4)
    assert.equal(again.messages.length, 0, 'the next fast step stays silent')
  } finally {
    clock.restore()
  }
})

test('a new turn reports even below the threshold', async () => {
  const clock = withClock(2_000_000)
  try {
    const box = makeCtx()
    const agent = makeAgent()
    box.services.set('agents', { list: () => [agent] })
    apply(box.ctx, { timeZone: 'Asia/Shanghai', minGapMs: 600_000, locale: 'zh' })
    await runStep(agent, 1, 1)
    clock.advance(3_000)
    const turn = await runStep(agent, 2, 1)
    assert.equal(turn.messages.length, 1)
    assert.match(turn.messages[0].content[0].text, /新一轮开始/u)
  } finally {
    clock.restore()
  }
})

test('stepNotice off keeps the tool and never appends', async () => {
  const clock = withClock(3_000_000)
  try {
    const box = makeCtx()
    const agent = makeAgent()
    box.services.set('agents', { list: () => [agent] })
    apply(box.ctx, { timeZone: 'Asia/Shanghai', stepNotice: 'off' })
    await runStep(agent, 1, 1)
    clock.advance(600_000)
    const step = await runStep(agent, 1, 2)
    assert.equal(step.messages.length, 0)
    assert.equal(box.tools[0].name, 'clock')
  } finally {
    clock.restore()
  }
})

test('the clock tool returns zone-local facts and a model-facing render', async () => {
  const clock = withClock(Date.parse('2026-12-04T06:32:30Z'))
  try {
    const box = makeCtx()
    const agent = makeAgent()
    box.services.set('agents', { list: () => [agent] })
    apply(box.ctx, { timeZone: 'Asia/Shanghai', locale: 'zh' })
    await runStep(agent, 1, 1)
    clock.advance(138_000)

    const tool = box.tools[0]
    const value = await tool.execute({}, { agent })
    assert.equal(value.local, '2026-12-04 14:34:48')
    assert.equal(value.timezone, 'Asia/Shanghai')
    assert.equal(value.utcOffset, '+08:00')
    assert.equal(value.sinceLastStepMs, 138_000)
    assert.ok(value.sessionElapsedMs >= 138_000)

    const blocks = tool.output.render({}, value)
    assert.ok(Array.isArray(blocks) && blocks.length === 1)
    assert.equal(blocks[0].type, 'text')
    assert.match(blocks[0].text, /现在是 2026-12-04 14:34:48 \+08:00/u)
    assert.match(blocks[0].text, /距上一模型步骤 2 分 18 秒/u)
  } finally {
    clock.restore()
  }
})

test('a throwing message constructor degrades to no notice instead of failing the step', async () => {
  const clock = withClock(4_000_000)
  try {
    const box = makeCtx()
    const agent = makeAgent()
    box.services.set('agents', { list: () => [agent] })
    apply(box.ctx, { timeZone: 'Asia/Shanghai', minGapMs: 0 })
    await runStep(agent, 1, 1)
    clock.advance(10_000)

    globalThis.__CLOCK_TEST_THROW__ = true
    try {
      const step = await runStep(agent, 1, 2)
      assert.equal(step.kind, 'enter', 'the step must still enter')
      assert.equal(step.messages.length, 0, 'no message is appended when the constructor throws')
      assert.ok(box.warnings.some((entry) => String(entry[0]).includes('cannot append step notice')))
    } finally {
      globalThis.__CLOCK_TEST_THROW__ = false
    }
  } finally {
    clock.restore()
  }
})

test('agents created later are attached through agent/created', async () => {
  const clock = withClock(5_000_000)
  try {
    const box = makeCtx()
    box.services.set('agents', { list: () => [] })
    apply(box.ctx, { timeZone: 'Asia/Shanghai', minGapMs: 0 })
    const agent = makeAgent()
    const created = box.handlers.get('agent/created')?.[0]
    assert.ok(created, 'agent/created listener registered')
    created({ agent })
    assert.equal(agent.handlers.get('agent/pre-step')?.length, 1)
    const first = await runStep(agent, 1, 1)
    assert.equal(first.messages.length, 0)
  } finally {
    clock.restore()
  }
})