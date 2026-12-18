import { readFileSync } from 'node:fs'
import { validateJsonSchemaValue } from '@nomix-ai/nomix-harness/plugin/tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KnowledgeGatewayProvider } from '../plugin/gateway-provider.js'
import { gatewayCall, samples, resource, pagination } from './gateway-fixtures.js'
import { operations } from '../plugin/manifest.js'
import type { KnowledgeOperationContext } from '../plugin/service.js'

const { paths } = JSON.parse(readFileSync(new URL('../contracts/knowledge-gateway.openapi.json', import.meta.url), 'utf8'))
afterEach(() => vi.unstubAllGlobals())

describe('Gateway HTTP and public OpenAPI contract', () => {
  it.each(operations)('$key sends the declared request and consumes only a valid receipt', async op => {
    const ctx: KnowledgeOperationContext = {
      identity: { sessionId: 'session', principalId: 'alice', userAssertion: 'alice-assertion', expiresAtEpochSeconds: Math.floor(Date.now() / 1000) + 60 },
      credentials: { resolve: async () => ({ value: 'service-credential' }) } as never,
      signal: AbortSignal.timeout(5000), requestId: 'req', toolCallId: 'call',
    }
    const invoke = gatewayCall(new KnowledgeGatewayProvider('https://example.invalid', 'TOKEN', 1000, 4096, [op.key]), ctx)
    const route = paths[op.path][op.method.toLowerCase()]
    expect(route.operationId).toBe(op.operation)
    const args: unknown[] = []
    if (op.pathKey) args.push(resource[op.pathKey])
    const input = Object.fromEntries(Object.entries(op.fields).map(([field, spec]) => [field,
      spec.type === 'integer' ? 1 : spec.type === 'object' ? { authorization: 'public' }
        : spec.type === 'array' ? ['id'] : 'text']))
    if (op.input) args.push(input)
    if (op.write) args.push({ idempotencyKey: 'write-key' })
    const run = () => Reflect.apply(invoke, undefined, [op.key, ...args])
    const paged = op.key === 'listSpaces' || op.key === 'listDocuments'
    const data = samples[op.key]
    const meta = { requestId: 'req', traceId: 'trace', success: true, ...(paged ? { pagination: { ...pagination, pageSize: 1 } } : {}) }
    const status = op.write ? 202 : 200
    const response = route.responses[status].content['application/json'].schema
    expect(validateJsonSchemaValue(response, { data, meta })).toEqual([])
    const fetcher = vi.fn(async (_url: URL, _init: RequestInit) => Response.json({ data, meta }, { status }))
    vi.stubGlobal('fetch', fetcher)
    await expect(run()).resolves.toEqual(paged ? { ...data, pagination: meta.pagination } : data)
    const [url, init] = fetcher.mock.calls[0]!
    const headers = new Headers(init.headers)
    expect(init.method).toBe(op.method)
    expect(url.pathname).toBe(op.path.replace(/\{\w+\}/, String(args[0])))
    expect(headers.get('authorization')).toBe('Bearer service-credential')
    expect(headers.get('x-user-assertion')).toBe('alice-assertion')
    expect(headers.get('x-harness-session-id')).toBe('session')
    expect(headers.get('idempotency-key')).toBe(op.write ? 'write-key' : null)
    for (const param of route.parameters) {
      if (param.in === 'header') expect(headers.has(param.name)).toBe(true)
      if (param.in === 'query') expect(url.searchParams.get(param.name)).toBe(String(input[param.name]))
    }
    if (route.requestBody) {
      const body = JSON.parse(init.body as string)
      expect(body).toEqual(input)
      expect(validateJsonSchemaValue(route.requestBody.content['application/json'].schema, body)).toEqual([])
    } else {
      expect(init.body).toBeUndefined()
      expect(headers.has('content-type')).toBe(false)
    }

    fetcher.mockResolvedValueOnce(Response.json({ data: { ...data, token: 'private', downloadUrl: 'internal' }, meta }))
    await expect(run()).resolves.toEqual(paged ? { ...data, pagination: meta.pagination } : data)
    const broken = {}
    expect(validateJsonSchemaValue(response, { data: broken, meta })).not.toHaveLength(0)
    fetcher.mockResolvedValueOnce(Response.json({ data: broken, meta }))
    await expect(run()).rejects.toMatchObject({ status: 502 })
    if (paged) {
      const incomplete = { ...meta, pagination: null }
      expect(validateJsonSchemaValue(response, { data, meta: incomplete })).not.toHaveLength(0)
      fetcher.mockResolvedValueOnce(Response.json({ data, meta: incomplete }))
      await expect(run()).rejects.toMatchObject({ status: 502 })
    }
    for (const code of [401, 403]) {
      fetcher.mockResolvedValueOnce(Response.json({ data }, { status: code }))
      await expect(run()).rejects.toMatchObject({ status: code })
    }
  })
})
