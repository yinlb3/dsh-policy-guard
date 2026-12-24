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
  assert.equal('engines' in manifest, false)
  assert.equal(manifest.publishConfig?.access, 'public')
  assert.equal(manifest.scripts?.prepublishOnly, 'node --test')
  assert.equal(manifest.exports['./package.json'], './package.json')
  assert.ok(manifest.files.includes('src'))
  assert.ok(fs.existsSync(path.join(root, 'src', 'index.js')))
  assert.ok(fs.existsSync(path.join(root, 'src', 'client.js')))
  assert.ok(fs.existsSync(path.join(root, 'src', 'notify-entry.js')))
  assert.ok(fs.existsSync(path.join(root, 'src', 'guard-entry.js')))
  assert.ok(manifest.files.includes('guard'))
  assert.equal(manifest.exports['./guard'], './src/guard-entry.js')
  assert.equal(readJson('locale/zh.json').meta.title, '守卫与提醒')
  assert.equal(readJson('guard/locale/zh.json').meta.title, '守卫')
  assert.equal(readJson('notify/locale/zh.json').meta.title, '提醒')
  for (const relative of [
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
  assert.equal(manifest.exports['.'], './src/index.js')
  assert.equal(manifest.exports['./client'], './src/client.js')
  assert.equal(manifest.exports['./notify'], './src/notify-entry.js')
  assert.ok(manifest.files.includes('notify'))
  assert.ok(fs.existsSync(path.join(root, 'notify', 'icon.svg')))
  for (const f of ['en.json', 'zh.json']) {
    const value = readJson(`notify/locale/${f}`)
    assert.equal(typeof value.meta.title, 'string')
    assert.ok(value.meta.title.length > 0)
    assert.equal(typeof value.meta.description, 'string')
  }
  assert.equal(manifest.exports['./icon'], './icon.svg')
  assert.ok(manifest.files.includes('README_cn.md'))
  assert.ok(manifest.files.includes('LICENSE'))
  assert.ok(manifest.files.includes('bin'))
  assert.ok(manifest.files.includes('examples'))
  assert.ok(manifest.files.includes('docs'))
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
