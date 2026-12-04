#!/usr/bin/env node
/**
 * 安装自检：只读，不改任何文件。
 *
 * 用法：node scripts/verify-install.mjs [profileDir]
 * 默认 profileDir = $DSH_HOME/profiles/$DSH_PROFILE
 * （DSH_HOME 缺省 ~/.dsh，DSH_PROFILE 缺省 desktop）
 *
 * 退出码 0 = 全部通过；1 = 有失败项（逐条打印）。
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
const profileName = process.env.DSH_PROFILE ?? 'desktop'
const profileDir = process.argv[2] ?? join(home, 'profiles', profileName)
const bundleName = 'dsh-plugin-clock'
const checks = []

function check(label, fn) {
  try {
    const detail = fn()
    checks.push({ label: label, ok: true, detail: detail === undefined ? '' : String(detail) })
  } catch (error) {
    checks.push({ label: label, ok: false, detail: error instanceof Error ? error.message : String(error) })
  }
}

let manifest
check('profile 清单可读', function () {
  manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
  return join(profileDir, 'package.json')
})

check('dependencies 里登记了 file: 依赖', function () {
  const spec = manifest && manifest.dependencies ? manifest.dependencies[bundleName] : undefined
  if (typeof spec !== 'string' || spec.indexOf('file:') !== 0) {
    throw new Error('dependencies[' + bundleName + '] = ' + String(spec))
  }
  return spec
})

check('dsh.profile.bundles 里有该 bundle', function () {
  const bundles = manifest && manifest.dsh && manifest.dsh.profile ? manifest.dsh.profile.bundles : undefined
  if (!Array.isArray(bundles) || bundles.indexOf(bundleName) < 0) {
    throw new Error('bundles 未包含 ' + bundleName)
  }
  return String(bundles.length) + ' 个 bundle'
})

check('node_modules 链接存在且可读', function () {
  const target = join(profileDir, 'node_modules', bundleName, 'package.json')
  const parsed = JSON.parse(readFileSync(target, 'utf8'))
  if (parsed.name !== bundleName) throw new Error('名称不符: ' + parsed.name)
  return target
})

check('包自带的 cordis.patch.yml 存在', function () {
  const target = join(profileDir, 'node_modules', bundleName, 'cordis.patch.yml')
  const text = readFileSync(target, 'utf8')
  if (text.indexOf('id: clock') < 0) throw new Error('patch 里没有 id: clock')
  return target
})

check('lib/index.js 导出了 name / Config / apply', function () {
  // 只做静态文本检查：真正的模块加载需要宿主提供的 @deepseek-ai/* 依赖。
  const source = readFileSync(join(profileDir, 'node_modules', bundleName, 'lib', 'index.js'), 'utf8')
  const needles = ['export const name', 'export const Config', 'export function apply', 'agent/pre-step']
  for (let index = 0; index < needles.length; index += 1) {
    if (source.indexOf(needles[index]) < 0) throw new Error('缺少 ' + needles[index])
  }
  return 'statics ok'
})

let failed = 0
for (let index = 0; index < checks.length; index += 1) {
  const item = checks[index]
  if (!item.ok) failed += 1
  console.log((item.ok ? 'OK   ' : 'FAIL ') + item.label + (item.detail ? ' — ' + item.detail : ''))
}
if (failed === 0) {
  console.log('\n安装自检通过。重启 DSH Desktop 后开新会话，工具列表里应出现 clock。')
} else {
  console.log('\n' + failed + ' 项失败。')
}
process.exit(failed === 0 ? 0 : 1)
