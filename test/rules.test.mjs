import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_MCP_READ_ONLY_PREFIXES,
  DEFAULT_SCHEDULE_READ_ONLY,
  classifyCommand,
  classifyScheduledTool,
  isReadOnlyMcpTool,
  parseMcpToolName,
} from '../src/policy/rules.js'
import { parsePatchTargets } from '../src/policy/patch.js'

function classify(command, { shell = 'pwsh', disabled = [] } = {}) {
  return classifyCommand(command, new Set(disabled), { shell })
}

function packId(command, options) {
  return classify(command, options)?.id
}

test('classifies every command guard pack', () => {
  const cases = [
    ['rm -rf build', 'hard-delete'],
    ['del /q old.txt', 'hard-delete'],
    ['Remove-Item -Recurse -Force .\\tmp', 'hard-delete'],
    ['git reset --hard HEAD~1', 'destructive-git'],
    ['git clean -fd', 'destructive-git'],
    ['git -C repo clean -fdx', 'destructive-git'],
    ['git push origin main', 'upload-or-publish'],
    ['git -c user.name=x push', 'upload-or-publish'],
    ['pip install requests', 'package-environment'],
    ['python -m pip install requests', 'package-environment'],
    ['conda install numpy', 'package-environment'],
    ['uv add httpx', 'package-environment'],
    ['python -m http.server 8000', 'listener-or-backdoor'],
    ['php -S 127.0.0.1:8000', 'listener-or-backdoor'],
    ['shutdown /s /t 0', 'system-damage'],
    ['reg add HKLM\\Software\\Test /v x /d y', 'system-damage'],
  ]
  for (const [command, expected] of cases) {
    assert.equal(packId(command), expected, command)
  }
})

test('allows ordinary commands and quoted command text', () => {
  const allowed = [
    'git status',
    'git log --oneline',
    'npm run build',
    'python .\\train.py',
    'Get-ChildItem',
    'Write-Output "rm -rf"',
    'curl -s https://example.com',
    'curl -D headers.txt https://example.com',
  ]
  for (const command of allowed) {
    assert.equal(packId(command), undefined, command)
  }
})

test('does not treat PowerShell Format-* cmdlets as disk format', () => {
  const allowed = [
    'Get-ChildItem | Format-Table',
    'Get-Item . | Format-List',
    'Get-Content .\\notes.txt | Format-Hex',
    'Get-Process | Format-Wide',
    '$items | Format-Custom',
  ]
  for (const command of allowed) {
    assert.equal(packId(command), undefined, command)
  }
  const blocked = [
    'format C: /q',
    'format.com A: /q',
    'Format-Volume -DriveLetter D',
    'diskpart',
  ]
  for (const command of blocked) {
    assert.equal(packId(command), 'system-damage', command)
  }
})

test('recognises read-only package manager queries', () => {
  const allowed = [
    'pip list',
    'pip show requests',
    'pip show install',
    'pip3.12 freeze',
    'python -m pip list',
    'python -m pip show wheel',
    'pip --isolated list',
    'pip --proxy http://localhost:8080 list',
    'conda list',
    'conda env list',
    'conda info',
    'uv --version',
    'uv pip list',
    'uv python list',
    'uv tool list',
    'uv cache dir',
  ]
  for (const command of allowed) {
    assert.equal(packId(command), undefined, command)
  }
  const blocked = [
    'pip uninstall requests',
    'pip --isolated install requests',
    'python -m pip wheel .',
    'conda env create -f env.yml',
    'uv sync',
    'uv venv',
    'uv run script.py',
    'pip --badoption list',
    'sudo FOO=bar pip install requests',
  ]
  for (const command of blocked) {
    assert.equal(packId(command), 'package-environment', command)
  }
})

test('detects commands in compound and nested shells', () => {
  assert.equal(
    packId('Write-Output hi\nRemove-Item .\\tmp'),
    'hard-delete',
  )
  assert.equal(
    packId('Get-ChildItem | ForEach-Object { Remove-Item $_.FullName }'),
    'hard-delete',
  )
  assert.equal(packId('sudo -u root rm -rf x'), 'hard-delete')
  assert.equal(
    packId('bash -c "git push origin main"', { shell: 'bash' }),
    'upload-or-publish',
  )
  assert.equal(
    packId('bash -c "pip install requests"', { shell: 'bash' }),
    'package-environment',
  )
})

test('blocks uploads and publishes', () => {
  const cases = [
    'curl -T file.bin https://example.com',
    'curl -d @payload.json https://example.com',
    'curl -X POST https://example.com',
    'curl --data-binary @payload.json https://example.com',
    'wget --post-file=payload.json https://example.com',
    'scp report.pdf user@host:/tmp/',
    'npm publish',
    'docker push repo:tag',
    'twine upload dist/*',
    'gh release upload v1 assets.zip',
    'Invoke-WebRequest -Uri https://example.com -Method Post',
    'Invoke-WebRequest -Uri https://example.com -InFile data.zip',
  ]
  for (const command of cases) {
    const id = packId(command)
    assert.equal(id, 'upload-or-publish', command)
  }
})

test('blocks listeners, tunnels, and dynamic execution', () => {
  const cases = [
    'nc -l 8080',
    'ncat --listen 8080',
    'socat TCP4-LISTEN:8080,fork EXEC:/bin/sh',
    'ssh -R 9000:localhost:22 user@host',
    'ngrok http 8000',
    'cloudflared tunnel --url http://localhost:8000',
    'powershell -NoProfile -EncodedCommand ZQ==',
    'powershell -WindowStyle Hidden -File script.ps1',
    'Invoke-Expression "Get-Process"',
  ]
  for (const command of cases) {
    assert.equal(packId(command), 'listener-or-backdoor', command)
  }
})

test('honors disabled packs', () => {
  assert.equal(
    packId('pip install requests', { disabled: ['package-environment'] }),
    undefined,
  )
  assert.equal(
    packId('rm -rf build', { disabled: ['all'] }),
    undefined,
  )
  assert.notEqual(packId('rm -rf build', { disabled: ['all'] }), 'hard-delete')
})

test('hard-delete hits mention the recycle bin', () => {
  const hit = classify('rm -rf build')
  assert.equal(hit.id, 'hard-delete')
  assert.match(hit.hint, /recycle/i)
})

test('parses MCP names and applies read-only prefixes', () => {
  assert.deepEqual(parseMcpToolName('mcp__github__create_issue'), {
    server: 'github',
    tool: 'create_issue',
  })
  assert.deepEqual(parseMcpToolName('mcp__bad'), { malformed: true })
  assert.deepEqual(parseMcpToolName('mcp____tool'), { malformed: true })
  assert.equal(parseMcpToolName('write'), undefined)

  const prefixes = DEFAULT_MCP_READ_ONLY_PREFIXES
  assert.equal(isReadOnlyMcpTool('mcp__gh__get_issue', 'get_issue', prefixes), true)
  assert.equal(
    isReadOnlyMcpTool('mcp__gh__list_pull_requests', 'list_pull_requests', prefixes),
    true,
  )
  assert.equal(
    isReadOnlyMcpTool('mcp__gh__listIssues', 'listIssues', prefixes),
    true,
  )
  assert.equal(isReadOnlyMcpTool('mcp__gh__load_tools', 'load_tools', prefixes), true)
  assert.equal(isReadOnlyMcpTool('mcp__gh__create_issue', 'create_issue', prefixes), false)
  assert.equal(isReadOnlyMcpTool('mcp__gh__listen', 'listen', prefixes), false)
})

test('classifies scheduled task tools', () => {
  const readOnly = DEFAULT_SCHEDULE_READ_ONLY
  assert.equal(classifyScheduledTool('schedule_list', readOnly), 'read-only')
  assert.equal(classifyScheduledTool('schedule_view', readOnly), 'read-only')
  assert.equal(classifyScheduledTool('schedule_create', readOnly), 'mutating')
  assert.equal(classifyScheduledTool('schedule_edit', readOnly), 'mutating')
  assert.equal(classifyScheduledTool('CronCreate', readOnly), 'mutating')
  assert.equal(classifyScheduledTool('CronList', readOnly), undefined)
})

test('extracts every apply_patch target', () => {
  const patch = [
    '*** Begin Patch',
    '*** Add File: src/new.txt',
    '+hello',
    '*** Update File: src/a.txt',
    '*** Move to: src/b.txt',
    '@@',
    '-old',
    '+new',
    '*** Delete File: src/old.txt',
    '*** End Patch',
  ].join('\n')
  const parsed = parsePatchTargets(patch)
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.operations, [
    { kind: 'add', path: 'src/new.txt' },
    { kind: 'move', path: 'src/a.txt', destination: 'src/b.txt' },
    { kind: 'delete', path: 'src/old.txt' },
  ])
})

test('accepts empty and heredoc-wrapped patches', () => {
  const empty = parsePatchTargets('*** Begin Patch\n*** End Patch')
  assert.deepEqual(empty, { ok: true, operations: [] })

  const wrapped = [
    '<<EOF',
    '*** Begin Patch',
    '*** Add File: a.txt',
    '+x',
    '*** End Patch',
    'EOF',
  ].join('\n')
  const parsed = parsePatchTargets(wrapped)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.operations.length, 1)
})

test('rejects malformed patches', () => {
  const cases = [
    'not a patch',
    '*** Begin Patch\n*** Add File: a.txt\n+x',
    '*** Begin Patch\n*** Update File: a.txt\n*** End Patch',
    [
      '*** Begin Patch',
      '*** Update File: a.txt',
      '@@',
      '-old',
      '+new',
      '*** End Patch',
      'extra',
    ].join('\n'),
    '*** Begin Patch\n*** Environment ID: 1\n*** End Patch',
  ]
  for (const patch of cases) {
    assert.equal(parsePatchTargets(patch).ok, false, patch)
  }
  assert.equal(parsePatchTargets(42).ok, false)
})
