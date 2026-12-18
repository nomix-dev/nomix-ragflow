import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { RagFlowBusinessClient } from '../src/client.js'
import type { AgentInvocation, OpenAICompletion } from '../src/session-types.js'

const sdk = new RagFlowBusinessClient({ baseURL: 'https://native.example', accessToken: 'synthetic-key' })
const agent = { kind: 'agent', ownerId: 'agent1' } as const
const chat = { kind: 'chat', ownerId: 'chat1' } as const
const message = { memory_id: ['m'], user_id: 'u', agent_id: 'a', session_id: 's', user_input: 'question', agent_response: 'answer' }

function recordRequests(...results: unknown[]) {
  const requests: { url: URL; body: unknown; method: string | undefined }[] = []
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    requests.push({ url, method: init.method, body: init.body && JSON.parse(String(init.body)) })
    return Response.json({ code: 0, data: results.shift() })
  })
  return requests
}
afterEach(() => vi.unstubAllGlobals())

describe('native sessions and messages', () => {
  it('uses a single category for agent filter aggregation', async () => {
    const requests = recordRequests({ total: 1, filter: { owner: [] } })
    const result = await sdk.agents.list({ type: 'filter', canvas_category: 'agent_canvas' })
    expect(result.data?.filter.owner).toEqual([])
    expect(requests[0]!.url.searchParams.getAll('canvas_category')).toEqual(['agent_canvas'])
    expect(() => sdk.agents.list({ type: 'filter', canvas_category: 'a,b' })).toThrow(/canvas_category/)
    // @ts-expect-error The filter endpoint compares one category by equality.
    expect(() => sdk.agents.list({ type: 'filter', canvas_category: ['a', 'b'] })).toThrow(/canvas_category/)
    expect(requests).toHaveLength(1)
  })

  it.each(['REQUEST_CANCELLED', 'REQUEST_TIMEOUT', 'REQUEST_FAILED'])('preserves %s during an HTTP error body read', async code => {
    const controller = new AbortController()
    vi.stubGlobal('fetch', async (_url: URL, { signal }: { signal: AbortSignal }) => {
      const body = new ReadableStream<Uint8Array>({
        start(out) {
          signal.addEventListener('abort', () => out.error(signal.reason), { once: true })
          out.enqueue(new TextEncoder().encode('{"error":'))
        },
        pull(out) {
          if (code === 'REQUEST_CANCELLED') controller.abort()
          if (code === 'REQUEST_FAILED') out.error(new Error('connection interrupted'))
        },
      })
      return new Response(body, { status: 400 })
    })
    const client = new RagFlowBusinessClient({ baseURL: 'https://native.example', accessToken: 'synthetic-key', timeoutMs: 50 })
    await expect(client.sessions.invoke(agent, { stream: true, question: 'q' }, { signal: controller.signal })).rejects.toMatchObject({ code })
  })

  it('returns native validation diagnostics without logging provider details by default', async () => {
    const failure = { code: 101, message: 'secret native validation', detail: { field: 'name' }, data: { errors: ['invalid'] } }
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(failure)))
    const error = await sdk.chats.create({ name: ' ' }).catch(reason => reason)
    expect(error).toMatchObject({ code: 101, status: 200, details: failure })
    expect(String(error)).not.toContain('secret')
    expect(JSON.stringify(error)).not.toContain('secret')
  })

  it('encodes scalar CSV fields and repeated filters according to the endpoint', async () => {
    const requests = recordRequests()
    const query = { owner_ids: ['a', 'b'], tags: ['x', 'y'], sort: ['name:asc', 'create_time:desc'] }
    await sdk.agents.list({ ...query, canvas_category: ['agent_canvas', 'compilation_template_group'] })
    await sdk.memories.list({ owner_ids: query.owner_ids, memory_type: ['raw', 'semantic'] })
    await sdk.chats.list({ sort: query.sort, owner_ids: query.owner_ids })
    await sdk.sessions.list(chat, { sort: query.sort, include_history: false })
    await sdk.sessions.list(agent, { dsl: false, keywords: 'alpha', from_date: '2025-01-01' })
    const params = requests[0]!.url.searchParams
    expect(params.getAll('owner_ids')).toEqual(['a,b'])
    expect(params.getAll('tags')).toEqual(['x,y'])
    expect(params.getAll('canvas_category')).toEqual(['agent_canvas,compilation_template_group'])
    for (const index of [0, 2, 3]) {
      expect(requests[index]!.url.searchParams.getAll('sort')).toEqual(['name:asc,create_time:desc'])
    }
    expect(requests[1]!.url.searchParams.getAll('memory_type')).toEqual(['raw', 'semantic'])
    expect(requests[2]!.url.searchParams.getAll('owner_ids')).toEqual(['a', 'b'])
    expect(requests[3]!.url.searchParams.get('include_history')).toBe('false')
    expect(requests[4]!.url.search).toBe('?dsl=false&keywords=alpha&from_date=2025-01-01')
    expect(requests[1]!.url.searchParams.getAll('owner_ids')).toEqual(['a', 'b'])
    expect(() => sdk.memories.list({ ids: 'm' } as never)).toThrow(/ids/)
  })

  it('sends typed resource configuration and preserves the native update results', async () => {
    const requests = recordRequests({ id: 'chat1' }, { update_time: 12 }, { id: 's', messages: [] }, { id: 'm' })
    const settings = { prompt_config: { quote: true }, dataset_ids: ['d'], decision_id: null }
    const draft = { dsl: { graph: {} }, autosave: true }
    const memory = { permissions: 'me', memory_size: 1024, temperature: 0.2 }
    const updatedChat = await sdk.chats.update('chat1', settings)
    const updatedAgent = await sdk.agents.update('agent1', draft)
    const session = await sdk.sessions.updateChat('chat1', 's', { name: 'new' })
    const updatedMemory = await sdk.memories.update('m', memory)
    expect(requests.map(request => request.body)).toEqual([settings, draft, { name: 'new' }, memory])
    expectTypeOf(updatedChat.data?.id).toEqualTypeOf<string | undefined>()
    expectTypeOf(updatedAgent.data?.update_time).toEqualTypeOf<number | null | undefined>()
    expect(updatedAgent.data).toEqual({ update_time: 12 })
    expect(session.data?.messages).toEqual([])
    expect(updatedMemory.data?.id).toBe('m')
  })

  it('requests history details only for compatible session kinds', async () => {
    const requests = recordRequests()
    await sdk.sessions.get(agent, 's', { include_dsl: true, include_reference: true, include_prompt: false })
    await sdk.sessions.get(chat, 's', { include_prompt: true })
    expect(requests[0]!.url.pathname).toBe('/api/v1/agents/agent1/sessions/s')
    expect(Object.fromEntries(requests[0]!.url.searchParams)).toEqual({ include_dsl: 'true', include_reference: 'true', include_prompt: 'false' })
    expect(requests[1]!.url.search).toBe('?include_prompt=true')
    expect(() => sdk.sessions.get(chat, 's', { include_dsl: true })).toThrow(/include_dsl/)
    expect(requests).toHaveLength(2)
  })

  it('preserves native events without interpreting their text', async () => {
    const event = { event: 'message', data: { content: 'Agent run failed.' }, session_id: 's', message_id: 'm', task_id: 's', created_at: 1 }
    const requests = recordRequests(event, { session_id: 's' })
    const result = await sdk.sessions.invoke(agent, { question: 'q' })
    expectTypeOf(result.data).toEqualTypeOf<AgentInvocation | undefined>()
    expect(result.data).toEqual(event)
    expect(requests[0]!.body).toEqual({ agent_id: 'agent1', question: 'q', stream: false })
    expect((await sdk.sessions.invoke(agent, { question: 'q' })).data).toEqual({ session_id: 's' })
  })

  it('passes native validation to the server and keeps message filters independent', async () => {
    const requests = recordRequests()
    await sdk.memoryMessages.create(message)
    expect(requests[0]!.body).toEqual(message)
    await sdk.memoryMessages.recent({ memory_id: ['m', 'n'], limit: 1 })
    expect(requests[1]!.url.searchParams.getAll('memory_id')).toEqual(['m', 'n'])
    await sdk.memoryMessages.search({ query: 'q', top_n: 101 })
    expect(requests[2]!.url.search).toBe('?query=q&top_n=101')
  })

  it('validates all message paths against the signed int64 range and supports zero', async () => {
    const requests = recordRequests()
    for (const value of ['n', '-1', '1.5', '01', '9223372036854775808', '0/1']) {
      expect(() => sdk.memoryMessages.get('m', value)).toThrow(/message_id/)
      expect(() => sdk.memoryMessages.setStatus('m', value, false)).toThrow(/message_id/)
      expect(() => sdk.memoryMessages.delete('m', value)).toThrow(/message_id/)
    }
    await sdk.memoryMessages.get('m', '9223372036854775807')
    await sdk.memoryMessages.setStatus('m', '0', false)
    await sdk.memoryMessages.delete('m', '42')
    expect(requests.map(({ method, url }) => [method, url.pathname])).toEqual([
      ['GET', '/api/v1/messages/m:9223372036854775807/content'],
      ['PUT', '/api/v1/messages/m:0'],
      ['DELETE', '/api/v1/messages/m:42'],
    ])
    expect(requests[1]!.body).toEqual({ status: false })
  })

  it('rejects unsupported scope filters instead of sending requests with broader results', () => {
    const requests = recordRequests()
    for (const field of ['user_id', 'session_id', 'memory_id', 'status']) {
      expect(() => sdk.memoryMessages.list('m', { page: 1, [field]: 'x' })).toThrow(field)
    }
    for (const field of ['user_id', 'status', 'query']) {
      expect(() => sdk.memoryMessages.recent({ memory_id: 'm', [field]: 'x' })).toThrow(field)
    }
    expect(() => sdk.memoryMessages.search({ memory_id: 'm', user_id: ['a', 'b'] } as never)).toThrow(/user_id/)
    expect(() => sdk.memoryMessages.search({ memory_id: 'm', limit: 1 } as never)).toThrow(/limit/)
    expect(requests).toHaveLength(0)
  })

  it('passes only supported list, recent and search filters', async () => {
    const requests = recordRequests()
    await sdk.memoryMessages.list('m', { agent_id: ['a', 'b'], keywords: 's', page: 1, page_size: 100 })
    await sdk.memoryMessages.recent({ memory_id: 'm,n', agent_id: 'a', session_id: 's', limit: 100 })
    await sdk.memoryMessages.search({ memory_id: ['m', 'n'], agent_id: 'a', session_id: 's', user_id: 'u', query: 'q', top_n: 1, similarity_threshold: 0, keywords_similarity_weight: 1 })
    expect(requests.map(request => request.url.search)).toEqual([
      '?agent_id=a&agent_id=b&keywords=s&page=1&page_size=100',
      '?memory_id=m%2Cn&agent_id=a&session_id=s&limit=100',
      '?memory_id=m&memory_id=n&agent_id=a&session_id=s&user_id=u&query=q&top_n=1&similarity_threshold=0&keywords_similarity_weight=1',
    ])
  })

  it('accepts each native memory destination form without introducing aliases', async () => {
    const requests = recordRequests()
    for (const memory_id of ['m', 'm,n', ['m', 'n'], ['m,n']]) {
      const body = { ...message, memory_id, MEMORY_ID: ['other'] }
      await sdk.memoryMessages.create(body)
      expect(requests.at(-1)!.body).toEqual({ ...message, memory_id })
    }
  })

  it('keeps the selected owner and non-streaming mode independent of key order or case', async () => {
    const requests = recordRequests()
    for (const target of [chat, agent]) {
      const owner = target.kind + '_id'
      const input = { [owner]: 'ignored', stream: false, [owner.toUpperCase()]: 'other', StReAm: true, question: 'q' }
      await sdk.sessions.invoke(target, input)
      expect(requests.at(-1)!.body).toEqual({ [owner]: target.ownerId, stream: false, question: 'q' })
    }
  })

  it('dispatches Chat, Agent and OpenAI SSE responses without buffering frames', async () => {
    const frames = 'data: {"text":"one"}\n\ndata: [DONE]\n\n'
    const fetcher = vi.fn(async (_url: URL, _init: RequestInit) => new Response(frames, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } }))
    vi.stubGlobal('fetch', fetcher)
    for (const target of [chat, agent]) {
      const openAI = target.kind === 'agent'
      const response = await sdk.sessions.invoke(target, { stream: true, question: 'q', ...(openAI && { 'openai-compatible': true }) })
      expectTypeOf(response).toEqualTypeOf<Response>()
      expect(await response.text()).toBe(frames)
      const init = fetcher.mock.calls.at(-1)![1]
      expect(new Headers(init.headers).get('accept')).toBe('text/event-stream')
      expect(JSON.parse(String(init.body))).toMatchObject({ stream: true, ...(openAI && { 'openai-compatible': true }) })
    }
  })

  it('returns OpenAI completions directly and retains native errors before a stream starts', async () => {
    const completion = { id: 's', choices: [{ message: { role: 'assistant', content: 'answer' } }] }
    const failure = { code: 101, message: 'validation error' }
    const httpFailure = { error: { type: 'invalid_request_error', message: 'bad' } }
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json(completion))
      .mockResolvedValueOnce(Response.json(failure))
      .mockResolvedValueOnce(Response.json(httpFailure, { status: 400 })))
    const result = await sdk.sessions.invoke(agent, { 'openai-compatible': true, question: 'q' })
    expectTypeOf(result).toEqualTypeOf<OpenAICompletion>()
    expect(result).toEqual(completion)
    await expect(sdk.sessions.invoke(chat, { stream: true })).rejects.toMatchObject({ code: 101, details: failure })
    await expect(sdk.sessions.invoke(agent, { 'openai-compatible': true })).rejects.toMatchObject({ status: 400, code: 'HTTP_400', details: httpFailure })
  })

  it('omits ineffective session user fields and preserves both partial deletion structures', async () => {
    const partial = { success_count: 1, errors: ['not found'] }
    const wrapper = { Data: partial, Message: 'Partially deleted' }
    const requests = recordRequests({}, {}, partial, wrapper, partial)
    await sdk.sessions.create(chat, { user_id: 'ignored', name: 'n' } as never)
    await sdk.sessions.create(agent, { user_id: 'ignored', agent_version_id: 'v' } as never)
    expect(requests.map(request => request.body)).toEqual([{ name: 'n' }, { agent_version_id: 'v' }])
    expect((await sdk.sessions.delete(chat, ['1', '2'])).data?.errors).toEqual(partial.errors)
    expect((await sdk.sessions.delete(agent, ['1', '2'])).data?.Data?.success_count).toBe(1)
    expect((await sdk.chats.batchDelete(['1', '2'])).data).toEqual(partial)
  })

  it('accepts extended or disabled response budgets and limits ID conversion to memory records', async () => {
    const options = { baseURL: 'https://native.example', accessToken: 'test' }
    expect(() => new RagFlowBusinessClient({ ...options, timeoutMs: 600_000, maxResponseBytes: 100_000_000 })).not.toThrow()
    const client = new RagFlowBusinessClient({ ...options, timeoutMs: 0, maxResponseBytes: 0 })
    recordRequests({ source_id: 5 }, { messages: { message_list: [{ message_id: 8, task: { source_id: 5 }, extract: [{ message_id: 9, source_id: 8 }] }] } })
    expect((await client.memories.getConfig('m')).data?.source_id).toBe(5)
    const row = (await client.memoryMessages.list('m')).data!.messages.message_list[0]!
    expect(row).toEqual({ message_id: '8', task: { source_id: 5 }, extract: [{ message_id: '9', source_id: '8' }] })
  })

  it('does not infer execution status from event text or replace the original event', async () => {
    const events = ['done', 'Agent run failed.', '模型调用失败'].map(content => ({
      event: 'message', data: { content, reference: {} }, task_id: 't', session_id: 's', message_id: 'm', created_at: 2,
    }))
    recordRequests(...events)
    for (const event of events) {
      expect(await sdk.sessions.invoke(agent, { question: 'q' })).toEqual({ code: 0, data: event })
    }
  })

  it('round-trips int64 message IDs across every memory read without numeric rounding', async () => {
    const id = '9223372036854775807'
    const source = '9007199254740993'
    const item = `{"message_id":${id},"source_id":${source},"content":"message_id: 42"}`
    const results = [`{"messages":{"message_list":[${item}],"total_count":1},"storage_type":"raw"}`, item, `[${item}]`, `[${item}]`]
    const urls: string[] = []
    vi.stubGlobal('fetch', async (url: URL) => {
      urls.push(url.pathname)
      return new Response(`{"code":0,"data":${results.shift()}}`)
    })
    const list = await sdk.memoryMessages.list('m')
    const first = list.data!.messages.message_list[0]!
    expect(first.message_id).toBe(id)
    expect(first.source_id).toBe(source)
    expect(first.content).toBe('message_id: 42')
    expect((await sdk.memoryMessages.get('m', first.message_id)).data?.message_id).toBe(id)
    expect(urls[1]).toBe(`/api/v1/messages/m:${id}/content`)
    expect((await sdk.memoryMessages.search({ memory_id: 'm', query: 'q' })).data?.[0]?.message_id).toBe(id)
    expect((await sdk.memoryMessages.recent({ memory_id: 'm' })).data?.[0]?.message_id).toBe(id)
  })
})
