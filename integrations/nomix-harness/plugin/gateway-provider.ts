import { Schema, type Context } from '@nomix-ai/nomix-harness/plugin'
import { credentialRef } from '@nomix-ai/nomix-harness/plugin/credentials'
import { validateJsonSchemaValue } from '@nomix-ai/nomix-harness/plugin/tools'
import { inputSchema, isPaged } from './knowledge-contract.js'
import { operations } from './manifest.js'
import type { KnowledgeOperationContext, KnowledgeProvider, WriteOptions, KnowledgeHandlers } from './service.js'

export const name = 'nomix-knowledge-gateway-provider'
export const inject = ['knowledge', 'businessIdentity', 'credentials']

export interface Config {
  gatewayBaseURL: string
  serviceTokenRef: string
  requestTimeoutMs?: number
  artifactMaxBytes?: number
  operations?: string[]
}

const timeout = 60_000
const maxBytes = 10 * 1024 * 1024
const defaults = operations.filter(op => !op.optional).map(op => op.key)
export const Config = Schema.object({
  gatewayBaseURL: Schema.string().required(),
  serviceTokenRef: Schema.string().required(),
  requestTimeoutMs: Schema.number().step(1).min(1).max(300_000).default(timeout),
  artifactMaxBytes: Schema.number().step(1).min(1).max(64 * 1024 * 1024).default(maxBytes),
  operations: Schema.array(Schema.string()).default(defaults),
}) as unknown as Schema<Config>

type Route = typeof operations[number]
type Input = Record<string, unknown>
const invalid = () => new TypeError('Invalid Knowledge Gateway request')
class GatewayError extends Error {
  constructor(readonly status: number) {
    super(`Knowledge Gateway HTTP ${status}`)
  }
}
const protocol = () => new GatewayError(502)
const record = (value: unknown): value is Input => !!value && typeof value === 'object' && !Array.isArray(value)

function gatewayRoot(value: string) {
  let root: URL
  try { root = new URL(value) } catch { throw invalid() }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(root.hostname)
  if (root.protocol !== 'https:' && !(loopback && root.protocol === 'http:')) throw invalid()
  if (root.username || root.password || /[?#]/u.test(root.href)) throw invalid()
  return root.href.replace(/\/+$/u, '')
}

function header(value: unknown, max: number) {
  if (typeof value !== 'string' || value.length > max || !/^[\x21-\x7e]+$/u.test(value)) throw invalid()
  return value
}

function segment(value: unknown) {
  if (typeof value !== 'string' || !value || value.length > 256 || value === '.' || value === '..' || /[\s/\\\p{Cc}]/u.test(value)) throw invalid()
  return encodeURIComponent(value)
}

async function readEnvelope(response: Response, limit: number, requestId: string) {
  if (!response.ok || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw response.ok ? protocol() : new GatewayError(response.status)
  }
  const reader = response.body?.getReader()
  if (!reader) throw protocol()
  let bytes = 0
  let text = ''
  const decoder = new TextDecoder('utf-8', { fatal: true })
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > limit) {
        await reader.cancel()
        throw protocol()
      }
      text += decoder.decode(value, { stream: true })
    }
    const envelope = JSON.parse(text + decoder.decode())
    const meta = envelope?.meta
    if (meta?.success !== true || meta.requestId !== requestId || meta.error != null
      || !record(envelope.data)) throw protocol()
    header(meta.traceId, 256)
    return { data: envelope.data, pagination: meta.pagination }
  } finally {
    reader.releaseLock()
  }
}

function withCancellation<T>(signal: AbortSignal, work: () => Promise<T>) {
  signal.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    work().then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

export class KnowledgeGatewayProvider implements KnowledgeProvider {
  readonly id = 'knowledge-gateway'
  readonly handlers: KnowledgeHandlers
  private readonly root: string
  private readonly serviceRef

  constructor(gatewayBaseURL: string, serviceTokenRef: string,
    private readonly requestTimeoutMs = timeout, private readonly artifactMaxBytes = maxBytes, selected?: readonly string[]) {
    this.root = gatewayRoot(gatewayBaseURL)
    this.serviceRef = credentialRef(serviceTokenRef)
    if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > 300_000
      || !Number.isSafeInteger(artifactMaxBytes) || artifactMaxBytes < 1 || artifactMaxBytes > 64 * 1024 * 1024) throw invalid()
    const keys = selected ?? defaults
    const routes = operations.filter(op => keys.includes(op.key))
    if (routes.length !== keys.length) throw invalid()
    this.handlers = Object.fromEntries(routes.map(route =>
      [route.key, (ctx: KnowledgeOperationContext, ...args: unknown[]) => this.request(ctx, route, args)]))
  }

  private async request(ctx: KnowledgeOperationContext, route: Route, args: unknown[]) {
    const resource = route.pathKey ? args.shift() : undefined
    const path = route.path.replace(/\{[^}]+\}/u, () => segment(resource))
    const input = (route.input ? args.shift() ?? {} : {}) as Input
    const options = (args.shift() ?? {}) as Partial<WriteOptions>
    const deadline = AbortSignal.timeout(this.requestTimeoutMs)
    const signal = AbortSignal.any([ctx.signal, deadline, ...(options.signal ? [options.signal] : [])])
    const url = new URL(this.root + path)
    const paged = isPaged(route.key)
    if (validateJsonSchemaValue(inputSchema(route.fields), input).length) throw invalid()
    if (route.key === 'uploadDocument' || route.key === 'replaceDocument') {
      const id = input.fileResourceId
      if (typeof id !== 'string' || !id.trim() || /^https?:\/\//iu.test(id.trim())) throw invalid()
    }
    if (route.method === 'GET') {
      const query = paged ? { page: 1, pageSize: 20, ...input } : input
      for (const [key, value] of Object.entries(query)) if (value !== undefined) {
        url.searchParams.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value))
      }
    }
    const headers = new Headers({
      accept: 'application/json',
      'x-harness-session-id': header(ctx.identity.sessionId, 256),
      'x-tool-call-id': header(ctx.toolCallId, 256),
      'x-request-id': header(ctx.requestId, 256),
    })
    if (route.write) headers.set('idempotency-key', header(options.idempotencyKey, 128))
    try {
      return await withCancellation(signal, async () => {
        const body = route.input && route.method !== 'GET' ? JSON.stringify(input) : undefined
        if (body !== undefined) headers.set('content-type', 'application/json')
        const assertion = header(ctx.identity.userAssertion, 8192)
        if (!(ctx.identity.expiresAtEpochSeconds * 1000 > Date.now())) throw new GatewayError(401)
        const token = header((await ctx.credentials.resolve(this.serviceRef))?.value.trim(), 8192)
        signal.throwIfAborted()
        headers.set('authorization', 'Bearer ' + token)
        headers.set('x-user-assertion', assertion)
        const response = await fetch(url, {
          method: route.method, headers, signal, redirect: 'manual', ...(body === undefined ? {} : { body }),
        })
        const { data, pagination } = await readEnvelope(response, this.artifactMaxBytes, ctx.requestId)
        if (paged && (pagination?.page !== (input.page ?? 1) || pagination.pageSize !== (input.pageSize ?? 20))) throw protocol()
        return paged ? { ...data, pagination } : data
      })
    } catch (error) {
      ctx.signal.throwIfAborted()
      options.signal?.throwIfAborted()
      if (deadline.aborted) throw new DOMException('Knowledge Gateway timed out', 'TimeoutError')
      if (error instanceof GatewayError) throw error
      if (record(error) && (error.status === 401 || error.status === 403)) throw new GatewayError(error.status)
      throw new GatewayError(503)
    }
  }
}

export function apply(ctx: Context, config: Config) {
  ctx.knowledge.registerProvider(new KnowledgeGatewayProvider(config.gatewayBaseURL, config.serviceTokenRef,
    config.requestTimeoutMs, config.artifactMaxBytes, config.operations))
}
