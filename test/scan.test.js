import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync, constants } from 'node:zlib'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { scan, readTail, LimitError } from '../src/rescue.mjs'

const tmp = await mkdtemp(join(tmpdir(), 'guard-unit-'))
const header = { type: 'session', version: 4, id: 'private-id' }
const frame = s => zstdCompressSync(s, { params: { [constants.ZSTD_c_checksumFlag]: 1 } })
const pack = rows => rows.map(v => JSON.stringify(v) + '\n').join('')
const run = (...args) => promisify(execFile)(process.execPath, ['src/rescue.mjs', ...args], { windowsHide: true })
const text = value => [{ type: 'text', text: value }]
const prompt = (value, kind = 'user') => ['user/message', { source: { kind }, content: text(value) }, 'append']
const answer = value => ['assistant/message', { message: { content: [...text(value), { type: 'reasoning', text: 'hidden' }] },
  stream: ['hidden'] }, 'append']
const start = turn => ['turn/start', { turn }]
const end = turn => ['turn/end', { turn, reason: { kind: 'completed' } }]
const rows = [start(1), prompt('first'), answer('old'), end(1),
  ['compaction/summary', { summary: text('digest') }], start(2), prompt('second'), prompt('hidden', 'runtime-context'),
  ['request/header', { secret: 'hidden' }], ['tool/call', { arguments: 'hidden' }],
  ['tool/result', { message: { content: text('hidden') } }, 'append'],
  ['plugin:timeline/request', { value: 'hidden' }], answer('你好 🌍'),
  ['assistant/message', { message: { content: text('replacement') } }, { op: 'replace' }], end(2),
].map(([type, data, surfaceOp], seq) => ({ type, seq, data, surfaceOp }))
const raw = pack([header, ...rows])
const file = join(tmp, 'test.jsonl.zstd')
const plain = join(tmp, 'test.jsonl')
const content = Buffer.from(raw)
const pos = content.indexOf('🌍') + 1
const zipped = Buffer.concat([frame(content.subarray(0, pos)), frame(content.subarray(pos))])
before(async () => { await writeFile(file, zipped); await writeFile(plain, raw) })
after(async () => rm(tmp, { recursive: true, force: true, maxRetries: 4 }))

test('raw and concatenated frames give identical UTF-8 byte counts and event counts', async () => {
  for (const path of [file, plain]) {
    const stats = await scan(path, { maxEvents: rows.length })
    assert.equal(stats.events, rows.length)
    assert.equal(stats.decodedBytes, content.length)
    assert.equal(stats.storedBytes, path === plain ? content.length : zipped.length)
  }
})
test('all three budgets stop a read independently', async () => {
  for (const limits of [{ maxEvents: 1 }, { maxFileMiB: 0.0001 }, { maxDecodedMiB: 0.0001 }]) {
    await assert.rejects(scan(file, limits), e => e instanceof LimitError && e.code === 'DSH_SESSION_LIMIT')
  }
})
test('cancellation is observed before any file read', async () => {
  await assert.rejects(scan(file, { signal: AbortSignal.abort() }), { name: 'AbortError' })
})
test('an interrupted raw row cannot become a complete handoff', async () => {
  const p = join(tmp, 'partial.jsonl')
  await writeFile(p, raw.slice(0, -1))
  await assert.rejects(readTail(p), /Incomplete/)
})
test('bad checksums and torn zstd tails do not produce output', async () => {
  const broken = Buffer.from(zipped)
  broken[broken.length - 1] ^= 1
  for (const data of [broken, zipped.subarray(0, -1)]) {
    const p = join(tmp, 'bad.zstd')
    const out = join(tmp, 'missing.md')
    await writeFile(p, data)
    await assert.rejects(run('handoff', p, '--out', out))
    await assert.rejects(readFile(out), { code: 'ENOENT' })
  }
})
test('changed logs are rejected even when a new frame is valid', async () => {
  const p = join(tmp, 'changed.jsonl')
  await writeFile(p, raw)
  await assert.rejects(scan(p, { onRow: (_, line) => {
    if (line === 1) appendFileSync(p, pack(rows))
  } }), /changed during scan/)
})
test('only direct user and original visible assistant text is retained', async () => {
  const result = await readTail(file, { last: 1 })
  assert.equal(result.totalTurns, 2)
  assert.equal(result.turns.length, 1)
  assert.deepEqual(result.turns[0], { turn: 2, status: 'completed', calls: 1, prompt: 'second', response: '你好 🌍' })
  assert.equal(result.digest, undefined)
  assert.doesNotMatch(JSON.stringify(result), /private-id|hidden|first|replacement/)
  assert.equal(result.timelineBytes, Buffer.byteLength(pack([rows[11]])))
  assert.equal((await readTail(file, { summary: true })).digest, 'digest')
})
test('open turns stay open and cannot inherit an earlier answer', async () => {
  const p = join(tmp, 'unfinished.jsonl')
  await writeFile(p, raw + pack([{ seq: rows.length, type: 'turn/start', data: { turn: 3 } }]))
  const [t] = (await readTail(p, { last: 1 })).turns
  assert.equal(t.status, 'open')
  assert.equal(t.response, '')
})
test('rejects unknown generation, sequence gaps and malformed records without printing their bodies', async () => {
  const p = join(tmp, 'invalid.jsonl')
  for (const data of [pack([{ ...header, version: 5 }]), pack([header, rows[2]]), raw + '{private-secret\n']) {
    await writeFile(p, data)
    await assert.rejects(readTail(p), err => !err.message.includes('private-secret'))
  }
})
test('large message excerpts are bounded, preserve emoji and mask common key shapes', async () => {
  const p = join(tmp, 'wide.jsonl')
  const out = join(tmp, 'wide.md')
  const secret = 'sk-' + 'x'.repeat(24)
  const user = prompt('a'.repeat(2047) + '🌍'.repeat(30000) + secret)
  await writeFile(p, pack([header, rows[0], { ...rows[1], data: user[1] }]))
  await run('handoff', p, '--out', out)
  const str = await readFile(out, 'utf8')
  assert.ok(str.length < 5000 && str.includes('clipped') && str.includes('[REDACTED]'))
  assert.doesNotMatch(str, /�|xxxxxxxxxxxx/)
})
test('existing drafts and the source are never overwritten', async () => {
  const out = join(tmp, 'saved.md')
  await writeFile(out, 'keep')
  await assert.rejects(run('handoff', file, '--out', out), /EEXIST/)
  assert.equal(await readFile(out, 'utf8'), 'keep')
  await assert.rejects(run('handoff', file, '--out', file))
  assert.deepEqual(await readFile(file), zipped)
})
test('rejects unbounded turn counts', async () => {
  for (const last of [-1, 0, 13, NaN]) await assert.rejects(readTail(file, { last }), /--last/)
})
