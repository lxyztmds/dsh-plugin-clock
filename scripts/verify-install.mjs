#!/usr/bin/env node
/**
 * 安装自检：只读，不改任何文件。
 *
 * 用法：node scripts/verify-install.mjs [profileDir]
 * 默认 profileDir = D:/dsh-home/profiles/desktop
 *
 * 退出码 0 = 全部通过；1 = 有失败项（逐条打印）。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const profileDir = process.argv[2] ?? 'D:/dsh-home/profiles/desktop'
const bundleName = 'dsh-plugin-clock'
const checks = []

function check(label, fn) {
  try {
    const detail = fn()
    checks.push({ label, ok: true, detail: detail ?? '' })
  } catch (error) {
    checks.push({ label, ok: false, detail: error instanceof Error ? error.message : String(error) })
  }
}

let manifest
check('profile 清单可读', () => {
  manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
  return join(profileDir, 'package.json')
})

check('dependencies 里登记了 file: 依赖', () => {
  const spec = manifest?.dependencies?.[bundleName]
  if (typeof spec !== 'string' || !spec.startsWith('file:')) throw new Error(`dependencies[${bundleName}] = ${String(spec)}`)
  return spec
})

check('dsh.profile.bundles 里有该 bundle', () => {
  const bundles = manifest?.dsh?.profile?.bundles
  if (!Array.isArray(bundles) || !bundles.includes(bundleName)) throw new Error('bundles 未包含 ' + bundleName)
  return `${bundles.length} 个 bundle`
})

check('node_modules 链接存在且可读', () => {
  const target = join(profileDir, 'node_modules', bundleName, 'package.json')
  const parsed = JSON.parse(readFileSync(target, 'utf8'))
  if (parsed.name !== bundleName) throw new Error(`名称不符: ${parsed.name}`)
  return target
})

check('包自带的 cordis.patch.yml 存在', () => {
  const target = join(profileDir, 'node_modules', bundleName, 'cordis.patch.yml')
  const text = readFileSync(target, 'utf8')
  if (!text.includes('id: clock')) throw new Error('patch 里没有 id: clock')
  return target
})

check('lib/index.js 导出了 name / Config / apply', () => {
  // 只做静态文本检查：真正的模块加载需要宿主提供的 @deepseek-ai/* 依赖。
  const source = readFileSync(join(profileDir, 'node_modules', bundleName, 'lib', 'index.js'), 'utf8')
  for (const needle of ['export const name', 'export const Config', 'export function apply', 'agent/pre-step']) {
    if (!source.includes(needle)) throw new Error('缺少 ' + needle)
  }
  return 'statics ok'
})

let failed = 0
for (const item of checks) {
  if (!item.ok) failed += 1
  console.log(`${item.ok ? 'OK  ' : 'FAIL'} ${item.label}${item.detail ? ` — ${item.detail}` : ''}`)
}
console.log(failed === 0 ? '\n安装自检通过。重启 DSH Desktop 后开新会话，工具列表里应出现 clock。' : `\n${failed} 项失败。`)
process.exit(failed === 0 ? 0 : 1)
