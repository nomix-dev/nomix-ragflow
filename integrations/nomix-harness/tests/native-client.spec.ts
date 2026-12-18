import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RagFlowBusinessClient } from '../src/client.js'

const servers: Server[] = []
async function listen(server: Server) {
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected TCP address')
  return `http://127.0.0.1:${address.port}`
}
afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve())
    server.closeAllConnections()
  })))
})
const client = () => new RagFlowBusinessClient({ baseURL: 'https://native.example/proxy', accessToken: 'synthetic-key' })

describe('RAGFlow v1.1.0 server SDK', () => {
  it('maps every SDK operation to a registered Go route', async () => {
    const router = readFileSync(new URL('../../../internal/router/router.go', import.meta.url), 'utf8')
    const agents = readFileSync(new URL('../../../internal/router/agent_routes.go', import.meta.url), 'utf8')
    expect(router).toContain('v1 := authorized.Group("/api/v1")')
    expect(router).toContain('RegisterAgentRoutes(agents, r.agentHandler)')
    const groups = new Map<string, string>([['v1', '']])
    for (const [, name, prefix] of router.matchAll(/(\w+) := v1\.Group\("([^"]+)"/gu)) groups.set(name!, prefix!)
    groups.set('g', groups.get('agents')!)
    const routes = [...(router + '\n' + agents).matchAll(/^\s*(\w+)\.(GET|POST|PATCH|PUT|DELETE)\("([^"]*)"/gmu)]
      .filter(([, group]) => groups.has(group!))
      .map(([, group, method, route]) => ({
        method, path: new RegExp('^' + groups.get(group!) + route!.replace(/:\w+/gu, '[^/]+') + '$', 'u'),
      }))
    const fetcher = vi.fn(async (url: URL, init: RequestInit) => {
      expect(url.origin).toBe('https://native.example')
      expect(url.pathname.startsWith('/proxy/api/v1/')).toBe(true)
      const path = url.pathname.slice('/proxy/api/v1'.length)
      expect(routes.some(route => route.method === init.method && route.path.test(path)), `${init.method} ${path}`).toBe(true)
      if (path.endsWith('/chat/completions')) return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
      if (path.endsWith('/parse') || path.endsWith('/stop')) return Response.json({ code: 0, data: { success_count: 1 } })
      return path === '/datasets/d/documents/x' && init.method === 'GET'
        ? new Response('file', { headers: { 'content-disposition': 'attachment; filename="x"' } })
        : Response.json({ code: 0, data: {}, total: 9 })
    })
    vi.stubGlobal('fetch', fetcher)
    const c = client()
    await c.datasets.list(); await c.datasets.get('d'); await c.datasets.create({ name: 'name', parse_type: 1, parser_id: 'general' }); await c.datasets.update('d', { description: 'updated' }); await c.datasets.delete(['d'])
    await c.datasets.getMetadataConfig('d'); await c.datasets.updateMetadataConfig('d', { enabled: true, metadata: [{ key: 'subject', type: 'string' }], built_in_metadata: [] })
    await c.documents.list('d'); await c.documents.get('d', 'x'); await c.documents.upload('d', [{ body: new Blob(['file']), displayName: 'x' }]); await (await c.documents.download('d', 'x')).body?.cancel()
    await c.documents.uploadWeb('d', { name: 'web', url: 'https://example.org' }); await c.documents.createEmpty('d', { name: 'empty' })
    await c.documents.update('d', 'x', { enabled: 1 }); await c.documents.delete('d', ['x']); await c.documents.startParse('d', ['x']); await c.documents.stopParse('d', ['x'])
    await c.chunks.list('d', 'x'); await c.chunks.get('d', 'x', 'k'); await c.chunks.create('d', 'x', { content: 'text' }); await c.chunks.update('d', 'x', 'k', { available: true }); await c.chunks.delete('d', 'x', ['k'])
    await c.retrieval.search({ dataset_ids: ['d'], question: 'question', knowledge_compilation_scope: 'document' }); await c.pageIndex.getStructure('d', 'x')
    await c.chats.list(); await c.chats.get('x'); await c.chats.create({ name: 'chat' }); await c.chats.update('x', { name: 'updated' }); await c.chats.delete('x')
    await c.agents.list(); await c.agents.get('x'); await c.agents.create({ title: 'agent', dsl: { graph: { nodes: [], edges: [] } } }); await c.agents.update('x', { title: 'updated' }); await c.agents.delete('x')
    await c.templateGroups.list(); await c.templateGroups.get('x')
    await c.templateGroups.create({ name: 'group', templates: [{ name: 'graph', kind: 'graph', config: {
      kind: 'graph', entity: { fields: [{ type: 'organization', description: 'company' }] },
      relation: { fields: [{ type: 'acquisition', description: 'took over' }] },
    } }] })
    await c.templateGroups.update('x', { name: 'updated' }); await c.templateGroups.delete('x')
    for (const kind of ['chat', 'agent'] as const) {
      const target = { kind, ownerId: 'o' }
      await c.sessions.list(target); await c.sessions.get(target, 's'); await c.sessions.create(target, {}); await c.sessions.delete(target, ['s']); const stream = await c.sessions.invoke(target, { question: 'hello', stream: true })
      expect(JSON.parse(fetcher.mock.lastCall![1].body as string).stream).toBe(true)
      expect(stream).toBeInstanceOf(Response)
      expect(await stream.text()).toBe('data: [DONE]\n\n')
    }
    await c.chats.batchDelete(['x']); await c.sessions.updateChat('o', 's', { name: 'updated' })
    await c.memories.list(); await c.memories.getConfig('m'); await c.memories.create({ name: 'memory', memory_type: ['raw'], embd_id: 'embedding', llm_id: 'llm' }); await c.memories.update('m', { name: 'updated' }); await c.memories.delete('m')
    await c.memoryMessages.list('m'); await c.memoryMessages.create({ memory_id: ['m'], agent_id: 'a', session_id: 's', user_input: 'u', agent_response: 'r', user_id: 'user' })
    await c.memoryMessages.get('m', '42'); await c.memoryMessages.setStatus('m', '42', false); await c.memoryMessages.delete('m', '42'); await c.memoryMessages.search({ memory_id: ['m'], query: 'q' }); await c.memoryMessages.recent({ memory_id: ['m'], limit: 1 })
    expect(fetcher).toHaveBeenCalledTimes(63)
  })

  it('preserves native envelopes, pagination, snake_case body and explicit deletion keys', async () => {
    const fetcher = vi.fn(async () => Response.json({ code: 0, data: [], total: 12 }))
    vi.stubGlobal('fetch', fetcher)
    const c = client()
    expect(await c.datasets.list({ page: 2, page_size: 5 })).toEqual({ code: 0, data: [], total: 12 })
    await c.documents.get('d', 'x')
    expect(String((fetcher.mock.calls as unknown as [URL, RequestInit][]).at(-1)![0])).toBe('https://native.example/proxy/api/v1/datasets/d/documents?id=x')
    fetcher.mockResolvedValueOnce(Response.json({ code: 0, data: { success_count: 1 } }))
    await c.documents.startParse('d', ['x'])
    expect(JSON.parse((fetcher.mock.calls as unknown as [URL, RequestInit][]).at(-1)![1].body as string)).toEqual({ document_ids: ['x'] })
    await c.chunks.delete('d', 'x', ['k'])
    expect(JSON.parse((fetcher.mock.calls as unknown as [URL, RequestInit][]).at(-1)![1].body as string)).toEqual({ chunk_ids: ['k'], delete_all: false })
    expect(() => c.documents.delete('d', [])).toThrow()
    const partial = { code: 0, data: { success_count: 2, errors: ['Duplicate chat ids: b'] } }
    fetcher.mockResolvedValueOnce(Response.json(partial))
    expect(await c.chats.batchDelete(['b', 'a', 'b'])).toEqual(partial)
    expect(JSON.parse((fetcher.mock.calls as unknown as [URL, RequestInit][]).at(-1)![1].body as string)).toEqual({ ids: ['b', 'a', 'b'], delete_all: false })
    expect(() => c.documents.download('..', 'x')).toThrow()
  })

  it('sends real multipart files with refreshed native credentials, not business headers', async () => {
    const seen: string[] = []
    const origin = await listen(createServer(async (request, response) => {
      const data: Buffer[] = []
      for await (const part of request) data.push(Buffer.from(part))
      seen.push(request.headers.authorization!, Buffer.concat(data).toString())
      expect(request.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/u)
      expect(request.headers['x-user-assertion']).toBeUndefined()
      expect(request.headers['idempotency-key']).toBeUndefined()
      response.end('{"code":0,"data":[]}')
    }))
    let token = 0
    const c = new RagFlowBusinessClient({ baseURL: origin, accessToken: async () => `synthetic-${++token}` })
    for (let i = 0; i < 2; i++) await c.documents.upload('d', [{ body: new Blob(['binary-content']), displayName: 'x.pdf' }])
    expect(seen[0]).toBe('Bearer synthetic-1'); expect(seen[2]).toBe('Bearer synthetic-2')
    expect(seen[1]).toContain('name="file"; filename="x.pdf"'); expect(seen[1]).toContain('binary-content')
  })

  it('streams binary and JSON attachments, but rejects HTTP-200 native download errors', async () => {
    const origin = await listen(createServer((request, response) => {
      if (request.url?.endsWith('/bad')) { response.setHeader('content-type', 'application/json'); response.end('{"code":102,"message":"private native URL"}'); return }
      response.setHeader('content-disposition', 'attachment; filename="file.json"')
      response.setHeader('content-type', 'application/json')
      response.end('{"binary":"file"}')
    }))
    const c = new RagFlowBusinessClient({ baseURL: origin, accessToken: 'synthetic', maxResponseBytes: 100 })
    expect(await (await c.documents.download('d', 'x')).text()).toBe('{"binary":"file"}')
    await expect(c.documents.download('d', 'bad')).rejects.toMatchObject({ code: 102, message: 'RAGFlow request failed (102).' })
  })

  it.each([
    ['{"code":102,"message":"secret"}', 200, 100, 102],
    ['not json', 200, 100, 'INVALID_JSON_RESPONSE'],
    ['{}', 200, 100, 'INVALID_API_RESPONSE'],
    ['{"code":0,"data":"large"}', 200, 10, 'RESPONSE_TOO_LARGE'],
    ['secret', 503, 100, 'HTTP_503'],
    ['secret', 302, 100, 'REDIRECT_REJECTED'],
  ])('fails safely without retries: %s', async (body, status, maxResponseBytes, code) => {
    const fetcher = vi.fn(async () => new Response(body as string, { status: status as number }))
    vi.stubGlobal('fetch', fetcher)
    const c = new RagFlowBusinessClient({ baseURL: 'https://native.example', accessToken: 'synthetic', maxResponseBytes: maxResponseBytes as number })
    await expect(c.datasets.create({ name: 'x', parse_type: 1, parser_id: 'general' })).rejects.toMatchObject({ code })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each(['cancel', 'timeout'] as const)('keeps %s active while consuming a response body', async mode => {
    const controller = new AbortController()
    const origin = await listen(createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.write('{"code":0,')
      if (mode === 'cancel') controller.abort()
    }))
    const c = new RagFlowBusinessClient({ baseURL: origin, accessToken: 'synthetic', timeoutMs: 100 })
    await expect(c.datasets.list({}, { signal: controller.signal })).rejects.toMatchObject({ code: mode === 'cancel' ? 'REQUEST_CANCELLED' : 'REQUEST_TIMEOUT' })
  })

  it('bounds credential resolution and does not send pre-cancelled requests', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const c = new RagFlowBusinessClient({ baseURL: 'https://native.example', accessToken: () => new Promise<string>(() => undefined), timeoutMs: 10 })
    await expect(c.datasets.list()).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' })
    await expect(c.datasets.list({}, { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })
    expect(fetcher).not.toHaveBeenCalled()
  })
})
