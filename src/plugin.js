import z from '@deepseek-ai/schemastery'
import { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import * as jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import { scan } from './rescue.mjs'

export const name = 'session-guard'
export const Config = z.object({
  root: z.string().required(),
  compression: jsonl.JsonlCompressionSchema,
  listConcurrency: z.natural().min(1).default(3),
  maxFileMiB: z.natural().min(1).default(64),
  maxDecodedMiB: z.natural().min(1).default(192),
  maxEvents: z.natural().min(1).default(60000),
})

class Guard extends SessionPersistence {
  constructor(ctx, backend, limits) {
    super(ctx)
    this.backend = backend
    this.limits = limits
  }

  create(...args) { return this.backend.create(...args) }
  list(...args) { return this.backend.list(...args) }
  stat(...args) { return this.backend.stat(...args) }
  flush() { return this.backend.flush() }

  async open(id, access, options) {
    const { signal } = options ?? {}
    signal?.throwIfAborted()
    const entry = await this.backend.stat(id, options)
    // Pending sessions have no materialized file. The underlying backend
    // owns missing-session diagnostics, lease acquisition and migration.
    if (entry?.location?.kind === 'jsonl') {
      await scan(entry.location.path, { ...this.limits, signal })
      const current = await this.backend.stat(id, options)
      if (current?.revision !== entry.revision) throw new Error('Session changed before open. Retry.')
    }
    signal?.throwIfAborted()
    return this.backend.open(id, access, options)
  }
}

export async function apply(ctx, { root, compression, listConcurrency, ...limits }) {
  // Keep the original provider in a private service scope, with its own
  // handle tracking and normal lifetime. Only the outer service is public.
  const scope = ctx.isolate('sessionPersistence')
  let service
  ctx.effect(function* () {
    const inner = scope.plugin(jsonl, { root, compression, listConcurrency })
    yield inner.dispose
    service = ctx.plugin({
      name: 'session-guard-service',
      async apply(owner) {
        await inner.await()
        const storage = scope.get('sessionPersistence')
        if (!storage) throw new Error('JSONL provider did not activate')
        new Guard(owner, storage, limits)
      },
    })
    yield service.dispose
  }, 'session-guard providers')
  await service.await()
}
