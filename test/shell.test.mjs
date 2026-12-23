import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { analyzeShell, listShellCommands } from '../src/policy/shell.js'

const projectRoot = path.join(os.tmpdir(), 'dsh-policy-guard-shell-project')
const home = path.join(os.tmpdir(), 'dsh-policy-guard-shell-home')

function names(command, shell = 'bash') {
  return listShellCommands(command, { shell }).map((entry) => entry.name)
}

function writePaths(command, options = {}) {
  return analyzeShell(command, {
    shell: 'pwsh',
    cwd: projectRoot,
    home,
    env: {},
    ...options,
  }).writes.map((entry) => entry.path)
}

test('extracts simple commands from compound shell text', () => {
  const commands = listShellCommands(
    'git status; git push origin main && echo done',
    { shell: 'bash' },
  )
  assert.deepEqual(commands.map((entry) => entry.name), ['git', 'git', 'echo'])
  assert.deepEqual(commands[1].args, ['push', 'origin', 'main'])
})

test('skips shell keywords, wrappers, and pipeline scaffolding', () => {
  assert.ok(
    names('sudo -u root pip install requests', 'bash').includes('pip'),
  )
  assert.ok(
    names('if (Test-Path x) { Remove-Item x }', 'pwsh')
      .includes('remove-item'),
  )
  assert.deepEqual(
    names('Get-ChildItem | ForEach-Object { $_.Name }', 'pwsh')
      .slice(0, 2),
    ['get-childitem', 'foreach-object'],
  )
  assert.ok(
    names('Write-Output "rm -rf"', 'pwsh').every((entry) => entry !== 'rm'),
  )
})

test('recurses into nested shell interpreters', () => {
  assert.ok(names('bash -c "pip install requests"', 'bash').includes('pip'))
  assert.ok(
    names('pwsh -NoProfile -Command "Remove-Item x"', 'pwsh')
      .includes('remove-item'),
  )
  assert.ok(
    names('cmd /c "del x"', 'pwsh').includes('del'),
  )
  assert.ok(
    names('powershell -File script.ps1 -Command "x"', 'pwsh')
      .every((entry) => entry !== 'remove-item'),
  )
})

test('finds redirection and PowerShell output targets', () => {
  assert.deepEqual(
    writePaths('Out-File -FilePath "inside.txt" -InputObject x'),
    [path.join(projectRoot, 'inside.txt')],
  )
  assert.deepEqual(
    writePaths('Set-Content -Path "inside.txt" -Value x'),
    [path.join(projectRoot, 'inside.txt')],
  )
  assert.deepEqual(
    writePaths('"hello" > "redirected.txt"'),
    [path.join(projectRoot, 'redirected.txt')],
  )
  assert.deepEqual(
    writePaths('Get-ChildItem 2>&1'),
    [],
  )
  assert.deepEqual(
    writePaths('Write-Output "echo > fake.txt"'),
    [],
  )
})

test('tracks cd for later relative writes', () => {
  assert.deepEqual(
    writePaths('cd .. && Set-Content -Path "outside.txt" -Value x'),
    [path.resolve(projectRoot, '..', 'outside.txt')],
  )
  assert.deepEqual(
    writePaths('Set-Location ../ && Out-File -FilePath "outside.txt"'),
    [path.resolve(projectRoot, '..', 'outside.txt')],
  )
})

test('expands common shell path variables', () => {
  assert.deepEqual(
    writePaths(
      'Out-File -FilePath "$env:USERPROFILE/.dsh/MAINTENANCE"',
      { env: { USERPROFILE: home } },
    ),
    [path.join(home, '.dsh', 'MAINTENANCE')],
  )
  assert.deepEqual(
    writePaths(
      'Out-File -FilePath "$HOME/.dsh/MAINTENANCE"',
      { shell: 'bash', env: { HOME: home } },
    ),
    [path.join(home, '.dsh', 'MAINTENANCE')],
  )
  const unresolved = analyzeShell('Out-File -FilePath "$UNKNOWN/path"', {
    shell: 'pwsh',
    cwd: projectRoot,
    home,
    env: {},
  }).writes
  assert.equal(unresolved.length, 1)
  assert.equal(unresolved[0].resolved, false)
  assert.equal(unresolved[0].path, undefined)
})

test('extracts destinations of common write commands', () => {
  assert.deepEqual(
    writePaths('Copy-Item a.txt -Destination "out.txt"'),
    [path.join(projectRoot, 'out.txt')],
  )
  assert.deepEqual(
    writePaths('cp -t "dest" a.txt'),
    [path.join(projectRoot, 'dest')],
  )
  assert.deepEqual(
    writePaths('Move-Item "a.txt" "b.txt"'),
    [
      path.join(projectRoot, 'a.txt'),
      path.join(projectRoot, 'b.txt'),
    ],
  )
  assert.deepEqual(
    writePaths('curl -o "download.bin" https://example.com'),
    [path.join(projectRoot, 'download.bin')],
  )
  assert.deepEqual(
    writePaths('Invoke-WebRequest -Uri https://example.com -OutFile "page.html"'),
    [path.join(projectRoot, 'page.html')],
  )
  assert.deepEqual(
    writePaths('New-Item -ItemType Directory -Path "new-dir"'),
    [path.join(projectRoot, 'new-dir')],
  )
  assert.deepEqual(
    writePaths('mkdir -Force "new-dir"'),
    [path.join(projectRoot, 'new-dir')],
  )
})

test('recognises recycle helper targets, including wrapped PowerShell', () => {
  const helper = path.join(projectRoot, 'bin', 'recycle.ps1')
  const target = path.join(projectRoot, 'old.txt')
  assert.deepEqual(
    writePaths(`& "${helper}" -Paths "${target}"`),
    [target],
  )
  assert.deepEqual(
    writePaths(
      `powershell -NoProfile -File "${helper}" -Paths "${target}"`,
    ),
    [target],
  )
})

test('resolves sed in-place operands but not read-only sed', () => {
  assert.deepEqual(
    writePaths("sed -i 's/a/b/' file.txt", { shell: 'bash' }),
    [path.join(projectRoot, 'file.txt')],
  )
  assert.deepEqual(
    writePaths("sed 's/a/b/' file.txt", { shell: 'bash' }),
    [],
  )
})
