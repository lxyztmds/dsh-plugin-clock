// 仅用于离线单测的桩：真实 createUserMessage 由 DSH 宿主提供。
export function createUserMessage(input) {
  if (globalThis.__CLOCK_TEST_THROW__ === true) throw new Error('stub: cannot create user message')
  return { role: 'user', ...input }
}
