// Example DSH Policy Guard policy script.
// Read a PreToolUse payload from stdin, write one JSON decision to stdout,
// or write nothing and exit 0 to defer to the built-in policy.
import { readFileSync } from 'node:fs'

const payload = JSON.parse(readFileSync(0, 'utf8'))
const tool = payload.tool_name
const input = payload.tool_input ?? {}
const command = typeof input.command === 'string' ? input.command : ''

if (tool === 'pwsh' || tool === 'bash') {
  if (/\bterraform\s+apply\b/i.test(command)) {
    process.stdout.write(JSON.stringify({
      decision: 'deny',
      reason: 'Terraform apply belongs to the user, not the agent.',
    }))
    process.exit(0)
  }
  if (/\bdocker\s+(?:run|compose\s+up)\b/i.test(command)) {
    process.stdout.write(JSON.stringify({
      decision: 'ask',
      reason: 'Starting containers requires approval.',
      displayReason: {
        en: 'Starting containers requires approval.',
        zh: '启动容器需要批准。',
      },
    }))
    process.exit(0)
  }
}
