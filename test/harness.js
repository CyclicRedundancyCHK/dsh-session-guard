import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { constants, zstdCompressSync } from 'node:zlib'
import { scan } from '../src/rescue.mjs'
import { baseline } from './baseline.js'

const dsh = resolve(process.argv[2])
const spec = process.argv[3].startsWith('git+') ? process.argv[3] : resolve(process.argv[3])
const stress = process.argv.includes('--stress')
const mixed = process.argv.includes('--mixed')
const compare = process.argv.includes('--compare')
const root = await mkdtemp(join(tmpdir(), 'dsh-guard-'))
const cwd = join(root, 'project')
const home = join(root, 'home')
const store = join(home, 'sessions')
const patch = join(root, 'enable.yml')
const basic = join(root, 'base.yml')
const draft = join(root, 'draft.md')
const rescue = resolve('src/rescue.mjs')
const settings = await readFile('examples/enable.yml', 'utf8')
const marker = 'prism-' + randomBytes(8).toString('hex')
let requests = 0
let error

const server = createServer(async (req, res) => {
  try {
    assert.equal(req.url, '/v1/messages')
    const b = []
    for await (const chunk of req) b.push(chunk)
    const body = JSON.parse(Buffer.concat(b))
    const task = body.messages.flatMap(m => m.content)
      .filter(c => c.type === 'text').map(c => c.text).join('\n')
    ++requests
    const answer = task.includes('Return the checkpoint') ? task.match(/prism-[0-9a-f]{16}/)?.[0] :
      task.includes('Save checkpoint') ? 'Checkpoint ' + marker : 'OK'
    assert.ok(answer)
    const events = [
      { type: 'message_start', message: { id: 'm' + requests, role: 'assistant', type: 'message',
        model: body.model, content: [], usage: { input_tokens: 9, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } },
      { type: 'message_stop' },
    ]
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const event of events) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
    res.end()
  } catch (e) {
    error = e
    res.writeHead(400).end()
  }
})

async function run(args, { input, fail = false } = {}) {
  const env = { DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', DEEPSEEK_API_KEY: 'local-only',
    DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + server.address().port }
  for (const k of ['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'LANG', 'HOME',
    'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PNPM_HOME', 'CI']) if (process.env[k]) env[k] = process.env[k]
  const child = spawn(process.execPath, args, { cwd, env, windowsHide: true, timeout: 120000 })
  let stdout = '', stderr = ''
  child.stdout.setEncoding('utf8').on('data', s => { stdout += s })
  child.stderr.setEncoding('utf8').on('data', s => { stderr += s })
  child.stdin.end(input)
  const [code, signal] = await once(child, 'close')
  if (error) throw error
  assert.equal(signal, null)
  assert.doesNotMatch(stderr, /did not activate|without inject/)
  if (fail) {
    assert.ok(code !== 0, 'Expected a controlled refusal')
    assert.match(stdout + stderr, /DSH_SESSION_LIMIT/, stderr.slice(-900))
    return stdout + stderr
  }
  assert.equal(code, 0, stderr.slice(-1400) + stdout.slice(-800))
  return stdout
}

const headless = ['--profile', 'headless']
function invoke(id, prompt, guarded = true, fail = false, input) {
  return run([dsh, ...headless, '--patch', basic, ...(guarded ? ['--patch', patch] : []),
    '--permission-mode', 'read-only', '--approval-policy', 'never', '--json',
    ...(id ? ['--session-id', id] : []), prompt], { fail, input })
}

async function hash(file) {
  const h = createHash('sha256')
  for await (const chunk of createReadStream(file)) h.update(chunk)
  return h.digest('hex')
}

// Append synthetically generated, optional events to an actual v4 log.
// Each appended frame has a checksum and contains 256 complete events.
async function pad(log, frames) {
  let seq = (await scan(log)).events
  const data = { padding: 'X'.repeat(4000) }
  for (let i = 0; i < frames; i++) {
    const noise = mixed ? randomBytes(384 * 256).toString('base64') : ''
    let batch = ''
    for (let k = 0; k < 256; k++) {
      if (mixed) data.padding = noise.slice(k * 512, (k + 1) * 512) + 'X'.repeat(3488)
      batch += JSON.stringify({ type: 'plugin:guard-test/fixture', seq: seq++,
        time: Date.now(), ignorable: true, data }) + '\n'
    }
    await appendFile(log, zstdCompressSync(batch, { params: { [constants.ZSTD_c_checksumFlag]: 1 } }))
  }
}

try {
  await mkdir(cwd)
  await mkdir(home)
  await writeFile(basic, '- id: session-title-llm\n  disabled: true\n')
  await writeFile(patch, settings)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  console.log('DSH', (await run([dsh, '--version'])).trim())
  const initial = await invoke(null, 'Start a project', false)
  const id = JSON.parse(initial.split('\n')[0]).sessionId
  assert.ok(id)
  const path = (await readdir(store, { recursive: true })).find(f => f.endsWith('session.v4.jsonl.zstd'))
  const log = join(store, path)
  await run([dsh, 'plugin', ...headless, 'add', spec])
  assert.match(await run([dsh, ...headless, '--dump-config']), /name: ['"]?dsh-session-guard['"]?\s+disabled: true/)
  await pad(log, 3)
  assert.match(await invoke(id, 'Check normal resume'), /"text":"OK"/)
  assert.ok((await invoke(id, 'Save checkpoint', false)).includes(marker))
  const originalHash = await hash(log)
  if (compare) {
    const control = await baseline(dsh, store, id)
    assert.equal(control.events, (await scan(log)).events)
    console.log('Stock read, small control:', control.events)
  }
  const calls = requests
  for (const [from, to, expected] of [['maxEvents: 60000', 'maxEvents: 5', 'events'],
    ['maxDecodedMiB: 192', 'maxDecodedMiB: 1', 'decoded bytes']]) {
    await writeFile(patch, settings.replace(from, to))
    const refusal = await invoke(id, 'Should not reach model', true, true)
    assert.ok(refusal.includes(expected), refusal.slice(-700))
    console.log(refusal.match(/DSH_SESSION_LIMIT: [a-z ]+\d+ > \d+/)?.[0])
  }
  assert.equal(await hash(log), originalHash)
  assert.equal(requests, calls)
  if (stress) {
    await pad(log, 1030)
    await writeFile(patch, settings)
    const largeHash = await hash(log)
    const refusal = await invoke(id, 'Guard default test', true, true)
    assert.match(refusal, mixed ? /stored bytes/ : /decoded bytes|events/)
    console.log(refusal.match(/DSH_SESSION_LIMIT: [a-z ]+\d+ > \d+/)?.[0])
    assert.equal(requests, calls)
    if (compare) console.log('Stock read, large fixture:', await baseline(dsh, store, id))
    assert.equal(await hash(log), largeHash)
  }
  const before = await hash(log)
  const stats = JSON.parse(await run(['--max-old-space-size=96', rescue, 'handoff', log, '--out', draft, '--last', '1']))
  console.log(JSON.stringify(stats))
  if (stress) assert.ok(stats.decodedBytes > 1024 ** 3)
  const excerpt = await readFile(draft, 'utf8')
  assert.ok(excerpt.includes(marker))
  assert.doesNotMatch(excerpt, /Start a project|Check normal resume|XXXX|request\/header/)
  await writeFile(patch, settings)
  const result = await invoke(null, '-', true, false, 'Return the checkpoint code only.\n' + excerpt)
  const records = result.trim().split(/\r?\n/).map(line => JSON.parse(line))
  assert.notEqual(records[0].sessionId, id)
  assert.equal(records.at(-1).text, marker)
  assert.equal(await hash(log), before)
  await run([dsh, 'plugin', ...headless, 'remove', 'dsh-session-guard'])
  assert.doesNotMatch(await run([dsh, ...headless, '--dump-config']), /dsh-session-guard/)
  console.log('Small resume, blocked replay, source hash, new-session handoff and removal OK.')
} finally {
  server.close()
  server.closeAllConnections()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
