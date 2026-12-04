#!/usr/bin/env node
/**
 * 把本包名幂等地写进某个 profile 的 package.json 之 dsh.profile.bundles。
 *
 * 用法：node scripts/install-bundle-entry.mjs <profile package.json>
 *
 * 只做一件事：读 JSON、去重追加、原样写回（2 空格缩进 + 末尾换行）。
 * 不碰 dependencies、不碰 lockfile；依赖安装交给 pnpm add。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const manifestPath = process.argv[2]
if (manifestPath === undefined) {
  throw new Error('usage: node scripts/install-bundle-entry.mjs <profile package.json>')
}

const selfManifest = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'),
)
const bundleName = selfManifest.name

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
manifest.dsh ??= {}
manifest.dsh.profile ??= {}
const bundles = Array.isArray(manifest.dsh.profile.bundles) ? manifest.dsh.profile.bundles : []
if (!bundles.includes(bundleName)) bundles.push(bundleName)
manifest.dsh.profile.bundles = bundles
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
console.log('profile bundles:', bundles.join(', '))
