import { createServer } from 'node:http'
import { once } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Config, KnowledgeGatewayProvider } from '../plugin/gateway-provider.js'
import { gatewayCall } from './gateway-fixtures.js'
import type { KnowledgeOperationContext } from '../plugin/service.js'

const base = 'https://gateway.example'
const gateway = (url = base, timeout = 2000, limit = 4096, selected?: string[]) =>
  new KnowledgeGatewayProvider(url, 'KNOWLEDGE_SERVICE_TOKEN', timeout, limit, selected)
const envelope = (data: unknown, meta: object = {}) =>
  ({ data, meta: { success: true, requestId: 'request', traceId: 'trace', ...meta } })
function operation() {
  const controller = new AbortController()
  const resolve = vi.fn(async () => ({ value: 'machine-first', source: 'test' }))
  const ctx: KnowledgeOperationContext = {
    identity: { sessionId: 'session', principalId: 'alice', userAssertion: 'user-first', expiresAtEpochSeconds: Math.floor(Date.now() / 1000) + 60 },
    requestId: 'request', toolCallId: 'call', signal: controller.signal, credentials: { resolve } as never,
  }
  return { ctx, controller, resolve }
}

afterEach(() => vi.unstubAllGlobals())

describe('Knowledge Gateway provider', () => {
  it('keeps the default capabilities when Cordis applies its schema', () => {
    const config = Config({ gatewayBaseURL: base, serviceTokenRef: 'KEY' })
    const provider = gateway(base, 2000, 4096, config.operations)
    expect(Object.keys(provider.handlers)).toContain('listSpaces')
    expect(Object.keys(provider.handlers)).not.toContain('replaceDocument')
    expect(Object.keys(provider.handlers)).not.toContain('requestDownload')
    expect(Object.keys(provider.handlers)).not.toContain('uploadDocument')
    expect(Config({ gatewayBaseURL: base, serviceTokenRef: 'KEY', operations: [] }).operations).toEqual([])
    expect(() => gateway(base, 2000, 4096, ['unknown'])).toThrow()
  })

  it('accepts a file resource alone for replacements and rejects remote sources', async () => {
    const fetcher = vi.fn(async (_url: URL, _init: RequestInit) => Response.json(envelope({ documentId: 'd', operationId: 'o', status: 'OK' })))
    vi.stubGlobal('fetch', fetcher)
    const api = gatewayCall(gateway(base, 2000, 4096, ['replaceDocument']), operation().ctx)
    const options = { idempotencyKey: 'replace' }
    await expect(api('replaceDocument', 'd', { fileResourceId: 'https://outside.example/' }, options)).rejects.toThrow()
    await api('replaceDocument', 'd', { fileResourceId: 'file-1' }, options)
    expect(fetcher).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls[0]![1].body).toBe('{"fileResourceId":"file-1"}')
  })

  it('enforces the operation deadline without retrying', async () => {
    const fetcher = vi.fn(() => new Promise<Response>(() => {}))
    vi.stubGlobal('fetch', fetcher)
    const api = gatewayCall(gateway(base, 25), operation().ctx)
    await expect(api('getSpace', 's')).rejects.toMatchObject({ name: 'TimeoutError' })
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('uses the configured origin and fresh dual credentials for every request', async () => {
    const calls: Array<{ path?: string; authorization?: string; assertion?: string }> = []
    const server = createServer((req, res) => {
      calls.push({ path: req.url, authorization: req.headers.authorization, assertion: String(req.headers['x-user-assertion']) })
      if (req.headers['x-harness-session-id'] !== 'session' || req.headers['x-tool-call-id'] !== 'call'
        || req.headers['x-request-id'] !== 'request' || req.method !== 'GET') res.statusCode = 400
      res.end(JSON.stringify(envelope({ spaceId: 'space', name: 'docs' })))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('TCP address required')
      const { ctx, resolve } = operation()
      const api = gatewayCall(gateway('http://127.0.0.1:' + address.port + '/proxy/'), ctx)
      expect(await api('getSpace', 'space')).toEqual({ spaceId: 'space', name: 'docs' })
      resolve.mockResolvedValue({ value: 'machine-next', source: 'test' })
      const next = gatewayCall(gateway('http://127.0.0.1:' + address.port + '/proxy/'), {
        ...ctx, identity: { ...ctx.identity, userAssertion: 'user-next' },
      })
      await next('getSpace', 'space')
      const path = '/proxy/internal/v1/knowledge/spaces/space'
      expect(calls).toEqual([
        { path, authorization: 'Bearer machine-first', assertion: 'user-first' },
        { path, authorization: 'Bearer machine-next', assertion: 'user-next' },
      ])
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })

  it('respects explicit capabilities and validates the returned page', async () => {
    const pagination = { page: 2, pageSize: 4, totalItems: 5, totalPages: 2, hasNext: false }
    const fetcher = vi.fn(async (_url: URL) => Response.json(envelope({ items: [] }, { pagination })))
    vi.stubGlobal('fetch', fetcher)
    const api = gatewayCall(gateway(base, 2000, 4096, ['listDocuments']), operation().ctx)
    await expect(api('getSpace', 'space')).rejects.toThrow('Knowledge provider unavailable')
    expect(await api('listDocuments', 'space', { page: 2, pageSize: 4 })).toEqual({ items: [], pagination })
    expect(fetcher.mock.calls[0]![0].href).toBe(base + '/internal/v1/knowledge/spaces/space/documents?page=2&pageSize=4')
    await expect(api('listDocuments', 'space', { page: 3, pageSize: 4 })).rejects.toThrow()
  })

  it('checks the returned resource identity and every document in the requested space', async () => {
    const pagination = { page: 1, pageSize: 20, totalItems: 2, totalPages: 1, hasNext: false }
    const doc = { documentId: 'doc', knowledgeSpaceId: 'space', name: 'document' }
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json(envelope({ spaceId: 'other' })))
      .mockResolvedValueOnce(Response.json(envelope({ documentId: 'other' })))
      .mockResolvedValueOnce(Response.json(envelope({ citationId: 'other' })))
      .mockResolvedValueOnce(Response.json(envelope({ items: [doc, { ...doc, knowledgeSpaceId: 'other' }] }, { pagination })))
      .mockResolvedValueOnce(Response.json(envelope({ items: [{ documentId: 'doc', spaceId: 'space' }] }, { pagination })))
      .mockResolvedValueOnce(Response.json(envelope({ items: [doc, { ...doc, documentId: 'doc-2' }] }, { pagination })))
    vi.stubGlobal('fetch', fetcher)
    const api = gatewayCall(gateway(), operation().ctx)
    await expect(api('getSpace', 'space')).rejects.toMatchObject({ status: 502 })
    await expect(api('getDocument', 'doc')).rejects.toMatchObject({ status: 502 })
    await expect(api('getCitation', 'cite', { contextBefore: 0 })).rejects.toMatchObject({ status: 502 })
    await expect(api('listDocuments', 'space', {})).rejects.toMatchObject({ status: 502 })
    await expect(api('listDocuments', 'space', {})).rejects.toMatchObject({ status: 502 })
    await expect(api('listDocuments', 'space', {})).resolves.toMatchObject({ items: [doc, { ...doc, documentId: 'doc-2' }] })
    expect(fetcher.mock.calls[2]![0].href).toBe(base + '/internal/v1/knowledge/citations/cite?contextBefore=0')
  })

  it('checks operation IDs and sends an idempotency key only on mutations', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json(envelope({ operationId: 'other' })))
      .mockResolvedValueOnce(Response.json(envelope({ operationId: 'child', status: 'PENDING', parentOperationId: 'parent' })))
      .mockResolvedValueOnce(Response.json(envelope({ operationId: 'parent', parentOperationId: 'parent' })))
    vi.stubGlobal('fetch', fetcher)
    const api = gatewayCall(gateway(base, 2000, 4096, ['getOperation', 'retryOperation']), operation().ctx)
    const options = { idempotencyKey: 'key' }
    await expect(api('getOperation', 'parent')).rejects.toMatchObject({ status: 502 })
    await expect(api('retryOperation', 'parent', {}, options)).resolves.toMatchObject({ operationId: 'child' })
    await expect(api('retryOperation', 'parent', {}, options)).rejects.toMatchObject({ status: 502 })
    expect(fetcher.mock.calls[0]![1].headers.get('idempotency-key')).toBeNull()
    expect(fetcher.mock.calls[1]![1].headers.get('idempotency-key')).toBe('key')
    expect(fetcher.mock.calls[1]![0].pathname).toBe('/internal/v1/knowledge/operations/parent:retry')
  })

  it('uploads a file reference only with a valid idempotency key', async () => {
    const fetcher = vi.fn(async (_url: URL, _init: RequestInit) =>
      Response.json(envelope({ documentId: 'd', operationId: 'o', status: 'OK' })))
    vi.stubGlobal('fetch', fetcher)
    const api = gatewayCall(gateway(base, 2000, 4096, ['uploadDocument']), operation().ctx)
    const input = { documentName: 'sample', fileResourceId: 'folder/my file' }
    // @ts-expect-error Writes require an idempotency key.
    await expect(api('uploadDocument', 's', input, {})).rejects.toThrow()
    // @ts-expect-error Only a fileResourceId references a business file.
    await expect(api('uploadDocument', 's', { url: 'https://outside.example/' }, { idempotencyKey: 'key' })).rejects.toThrow()
    await api('uploadDocument', 's', input, { idempotencyKey: 'key' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, init] = fetcher.mock.calls[0]!
    expect(url.pathname).toBe('/internal/v1/knowledge/spaces/s/documents')
    expect(init.method).toBe('POST')
    expect(new Headers(init.headers).get('idempotency-key')).toBe('key')
    expect(JSON.parse(init.body as string)).toEqual(input)
  })

  it('preserves authorized custom metadata while shielding the actual credentials', async () => {
    const metadata = { authorization: 'public', apiKey: 'column label' }
    const data = { documentId: 'doc', name: 'n', spaceId: 's', metadata }
    const api = gatewayCall(gateway(), operation().ctx)
    vi.stubGlobal('fetch', async () => Response.json(envelope({ ...data, internal: 'private' })))
    await expect(api('getDocument', 'doc')).resolves.toEqual(data)
    for (const secret of ['machine-first', 'user-first']) {
      vi.stubGlobal('fetch', async () => Response.json(envelope({ ...data, metadata: { anyKey: secret } })))
      await expect(api('getDocument', 'doc')).rejects.toMatchObject({ status: 502 })
    }
  })

  it('rejects unsafe roots, path segments, stale identities and oversized headers', async () => {
    for (const url of ['http://gateway.example', 'https://user:pass@host', base + '?a=x', base + '#fragment']) {
      expect(() => gateway(url)).toThrow()
    }
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const { ctx } = operation()
    const api = gatewayCall(gateway(), ctx)
    for (const id of ['.', '..', 'a/b', 'a\\b', '']) await expect(api('getSpace', id)).rejects.toThrow()
    for (const changes of [{ expiresAtEpochSeconds: 0 }, { sessionId: '' }, { userAssertion: 'x'.repeat(8193) }]) {
      await expect(gateway().handlers.getSpace!({ ...ctx, identity: { ...ctx.identity, ...changes } }, 'space')).rejects.toThrow()
    }
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([401, 403, 409, 503])('retains HTTP %i without disclosing the gateway body', async status => {
    vi.stubGlobal('fetch', async () => Response.json({ error: 'secret' }, { status }))
    const api = gatewayCall(gateway(), operation().ctx)
    await expect(api('getSpace', 'space')).rejects.toMatchObject({ status, message: 'Knowledge Gateway HTTP ' + status })
  })

  it('does not follow redirects, retry failures, or disclose response bodies', async () => {
    const responses = [
      Response.redirect('https://outside.example/secret'),
      Response.json({ message: 'secret' }, { status: 503 }),
      Response.json(envelope({ spaceId: 'space' }, { requestId: 'other' })),
      Response.json(envelope({ spaceId: 'space', name: 'machine-first' })),
      Response.json(envelope({ spaceId: 'space', name: 'user-first' })),
      Response.json(envelope({ spaceId: 'space', name: 'x'.repeat(1024) })),
      new Response('secret'),
    ]
    const fetcher = vi.fn(async (_url: URL, _init: RequestInit) => responses.shift()!)
    vi.stubGlobal('fetch', fetcher)
    const api = gatewayCall(gateway(base, 2000, 512), operation().ctx)
    const expected = [302, 503, 502, 502, 502, 502, 503]
    expect(expected).toHaveLength(responses.length)
    for (const [index, status] of expected.entries()) {
      const i = index + 1
      const message = index === 3 || index === 4 ? 'Invalid knowledge result' : 'Knowledge Gateway HTTP ' + status
      await expect(api('getSpace', 'space')).rejects.toMatchObject({ status, message })
      expect(fetcher).toHaveBeenCalledTimes(i)
      expect(fetcher.mock.calls[i - 1]![1].redirect).toBe('manual')
    }
  })

  it('cancels pending credential resolution and never sends a late request', async () => {
    const { ctx, resolve, controller } = operation()
    let resume!: () => void
    resolve.mockImplementation(async () => {
      await new Promise<void>(done => { resume = done })
      return { value: 'secret', source: 'test' }
    })
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const api = gatewayCall(gateway(), ctx)
    const pending = api('getSpace', 'space')
    await vi.waitFor(() => expect(resolve).toHaveBeenCalledOnce())
    controller.abort()
    await expect(pending).rejects.toBe(controller.signal.reason)
    resume()
    await new Promise(done => setImmediate(done))
    expect(fetcher).not.toHaveBeenCalled()
  })
})
