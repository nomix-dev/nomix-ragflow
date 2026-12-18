import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '@nomix-ai/nomix-harness/plugin/agent'
import type { ToolRunContext } from '@nomix-ai/nomix-harness/plugin/tools'
import { RagFlowBusinessClient } from '../src/client.js'
import { definitions, type Toolset } from '../plugin/tools.js'

function fixture(level: Toolset = 'read', inlineResultMaxBytes = 4096) {
  const saveText = vi.fn(async () => ({ locator: 'spill:fixture', bytes: 50, retrievalHint: 'read spill:fixture' }))
  const agent = { id: 'session', ctx: { get: () => ({ saveText }) } } as unknown as Agent
  const config = { baseURL: 'https://ragflow.example', apiKeyRef: 'RAGFLOW_API_KEY', inlineResultMaxBytes, agentToolsets: [] }
  const client = new RagFlowBusinessClient({ baseURL: config.baseURL, accessToken: 'test-key' })
  const tools = definitions(agent, client, level, config)
  const call = (name: string, args: unknown, signal = new AbortController().signal, owner = agent) => {
    const tool = tools.find(t => t.name === name)!
    return tool.execute(args, { name, signal, agent: owner, callId: 'call' } as ToolRunContext)
  }
  return { call, names: tools.map(t => t.name), saveText }
}

afterEach(() => vi.unstubAllGlobals())
describe('Harness RAGFlow tools', () => {
  it('exposes read, write and destructive operations only in their configured toolsets', () => {
    const read = fixture().names
    const write = fixture('write').names
    const admin = fixture('admin').names
    expect(read).toContain('knowledge_search')
    expect(read).not.toContain('knowledge_document_upload')
    expect(write).toEqual(expect.arrayContaining([...read, 'knowledge_document_upload']))
    expect(write.filter(name => name.endsWith('_delete'))).toEqual([])
    expect(admin).toEqual(expect.arrayContaining([...write, 'knowledge_dataset_delete']))
    expect(new Set(admin).size).toEqual(admin.length)
  })

  it('keeps caller scope, passes arbitrary document metadata and never forwards unknown root parameters', async () => {
    const { call } = fixture('write')
    const requests: unknown[] = []
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
      requests.push([url.pathname, JSON.parse(String(init.body))])
      return Response.json({ code: 0, data: {} })
    })
    const query = { dataset_ids: ['d'], document_ids: ['doc'], question: 'q', knowledge_compilation_scope: 'all', page_size: 21 }
    await call('knowledge_search', { ...query, baseURL: 'https://other.example' })
    const meta_fields = { department: 'sales', custom: [3, 6] }
    await call('knowledge_document_update', { dataset_id: 'd', document_id: 'doc', meta_fields })
    expect(requests).toEqual([['/api/v1/retrieval', query], ['/api/v1/datasets/d/documents/doc', { meta_fields }]])
  })

  it('does not expose native failure payloads to a model', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ code: 401, message: 'private provider detail' }))
    const { call } = fixture()
    await expect(call('knowledge_dataset_list', {})).rejects.toMatchObject({ message: 'RAGFlow request failed (401).' })
  })

  it('rejects cross-session calls, invalid inputs and cancellation before transport', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const { call } = fixture()
    await expect(call('knowledge_dataset_list', {}, undefined, {} as Agent)).rejects.toThrow()
    await expect(call('knowledge_search', { question: 'missing dataset' })).rejects.toThrow()
    await expect(call('knowledge_dataset_list', {}, AbortSignal.abort())).rejects.toThrow()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('spills the complete native envelope under the executing session', async () => {
    const { call, saveText } = fixture('read', 10)
    const result = { code: 0, data: [{ id: 'd', name: '测试' }], total: 1 }
    vi.stubGlobal('fetch', async () => Response.json(result))
    await expect(call('knowledge_dataset_list', {})).resolves.toMatchObject({ kind: 'spill', locator: 'spill:fixture' })
    expect(saveText).toHaveBeenCalledWith(expect.objectContaining({ owner: { sessionId: 'session' }, content: JSON.stringify(result) }))
  })
})
