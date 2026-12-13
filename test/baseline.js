// Optional comparison, never pointed at a user's files. Only launched by
// --compare against the synthetic fixture. Node stops the isolated worker
// when it exceeds its old-generation limit, without killing the DSH host.
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

export function baseline(dsh, root, id) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { dsh, root, id },
      resourceLimits: { maxOldGenerationSizeMb: 96 },
    })
    const timeout = setTimeout(() => {
      worker.terminate()
      reject(new Error('Stock read timed out'))
    }, 120000)
    worker.on('exit', code => {
      clearTimeout(timeout)
      if (code) reject(new Error('Unexpected stock worker exit ' + code))
    })
    worker.on('message', resolve)
    worker.on('error', err => {
      if (err.code === 'ERR_WORKER_OUT_OF_MEMORY') resolve(err.code)
      else reject(err)
    })
  })
}

if (!isMainThread && workerData?.dsh) {
  const { root, id, dsh } = workerData
  const load = name => import(pathToFileURL(createRequire(dsh).resolve('@deepseek-ai/' + name)))
  const { Context } = await load('cordis')
  const backend = await load('dsh-session-persistence-jsonl')
  const ctx = new Context()
  try {
    await ctx.plugin(backend, { root, compression: 'zstd' })
    const handle = await ctx.sessionPersistence.open(id, 'read')
    try {
      const { events } = await handle.read()
      parentPort.postMessage({ events: events.length })
    } finally {
      await handle.close()
    }
  } finally {
    await ctx.fiber.dispose()
  }
}
