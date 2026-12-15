import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

function readJson(relative) {
  return JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8'))
}

test('package manifest exports and lists every runtime file', () => {
  const manifest = readJson('package.json')
  assert.equal(manifest.name, 'dsh-policy-guard')
  assert.equal(typeof manifest.version, 'string')
  assert.equal(manifest.type, 'module')
  assert.equal(manifest.license, 'MIT')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(typeof manifest.engines.dsh, 'string')
  for (const relative of [
    'index.js',
    'config.js',
    'events.js',
    'rules.js',
    'decision.js',
    'paths.js',
    'shell.js',
    'patch.js',
    'hooks.js',
    'hook-directory.js',
    'notify.js',
    'audit.js',
    'bin/recycle.ps1',
    'bin/recycle.sh',
    'bin/toast.ps1',
    'examples/policy.mjs',
    'cordis.patch.yml',
    'locale/en.json',
    'locale/zh.json',
    'icon.svg',
    'README.md',
    'README_cn.md',
    'LICENSE',
  ]) {
    assert.equal(
      fs.existsSync(path.join(root, relative)),
      true,
      `missing ${relative}`,
    )
  }
  assert.equal(manifest.exports['.'], './index.js')
  assert.equal(manifest.exports['./icon'], './icon.svg')
  assert.ok(manifest.files.includes('README_cn.md'))
  assert.ok(manifest.files.includes('LICENSE'))
  assert.ok(manifest.files.includes('bin'))
  assert.ok(manifest.files.includes('examples'))
  for (const relative of [
    'events.js',
    'hook-directory.js',
    'notify.js',
  ]) {
    assert.ok(
      manifest.files.includes(relative),
      `${relative} is missing from package.json files`,
    )
  }
})

test('locale metadata is valid and non-empty', () => {
  for (const locale of ['en', 'zh']) {
    const value = readJson(`locale/${locale}.json`)
    assert.equal(typeof value.meta.title, 'string')
    assert.ok(value.meta.title.length > 0)
    assert.equal(typeof value.meta.description, 'string')
    assert.ok(value.meta.description.length > 0)
  }
})

test('Unix helper uses LF line endings and both helpers are executable content', () => {
  const shell = fs.readFileSync(path.join(root, 'bin', 'recycle.sh'), 'utf8')
  assert.equal(shell.includes('\r\n'), false)
  assert.match(shell, /gio trash|trash-put/)
  const powershell = fs.readFileSync(
    path.join(root, 'bin', 'recycle.ps1'),
    'utf8',
  )
  assert.match(powershell, /SendToRecycleBin/)
})
