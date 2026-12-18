import { credentialRef } from '@nomix-ai/nomix-harness/plugin/credentials'
import { Context } from '@nomix-ai/nomix-harness/plugin'
import type { Agent } from '@nomix-ai/nomix-harness/plugin/agent'
import type { ToolRunContext } from '@nomix-ai/nomix-harness/plugin/tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import BusinessIdentityRuntime from '../plugin/business-identity.js'
import KnowledgeRuntime, { type KnowledgeHandlers, type KnowledgeOperationContext } from '../plugin/service.js'
import { samples, resource, pagination } from './gateway-fixtures.js'
import { operations } from '../plugin/manifest.js'
import { definitions, type Toolset } from '../plugin/tools.js'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.unstubAllGlobals()
})

function fixture() {
  const context = new Context()
  contexts.push(context)
  new KnowledgeRuntime(context)
  new BusinessIdentityRuntime(context)
  const knowledge = context.get('knowledge', true)!
  const businessIdentity = context.get('businessIdentity', true)!
  const services = { knowledge, businessIdentity, credentials: { resolve: async () => ({ value: 'service-key-value', source: 'test' }) } }
  const agent = {
    id: 'session',
    ctx: { get: (key: keyof typeof services) => services[key] },
  } as unknown as Agent
  const invoke = vi.fn(async (_ctx: KnowledgeOperationContext, ..._args: unknown[]): Promise<object> => ({ hits: [] }))
  const handlers: KnowledgeHandlers = Object.fromEntries(operations.map(op => [op.key, invoke]))
  const provider = { id: 'company', handlers }
  const remove = knowledge.registerProvider(provider)
  const tools = (level: Toolset) => definitions(agent, level, { agentToolsets: [] })
  const admin = tools('admin')
  const call = (name: string, input: unknown, signal = new AbortController().signal, owner = agent) =>
    admin.find(t => t.name === 'knowledge_' + name)!.execute({ input },
      { name, agent: owner, callId: 'call', signal } as ToolRunContext)
  const release = businessIdentity.bindSession({ sessionId: agent.id, principalId: 'alice', userAssertion: 'test', expiresAtEpochSeconds: Math.floor(Date.now()/1000) + 300 })
  return { agent, tools, knowledge, businessIdentity, services, provider, remove, release, invoke, call }
}

describe('Harness knowledge tools', () => {
  it.each(operations)('routes $tool to its declared business method', async op => {
    const { call, provider, invoke } = fixture()
    const input: Record<string, unknown> = {}
    for (const [field, spec] of Object.entries(op.parameters)) {
      if ('required' in spec) input[field] = resource[field] ?? 'business-' + field
    }
    const response = op.key === 'listSpaces' || op.key === 'listDocuments'
      ? { ...samples[op.key], pagination } : samples[op.key]
    const method = vi.fn(async (..._args: unknown[]) => response)
    Object.assign(provider.handlers, { [op.key]: method })
    await expect(call(op.tool.slice('knowledge_'.length), input)).resolves.toEqual(response)
    expect(invoke).not.toHaveBeenCalled()
    expect(method).toHaveBeenCalledOnce()
    const [, ...args] = method.mock.calls[0]!
    if (op.pathKey) expect(args.shift()).toBe(input[op.pathKey])
    if (op.input) {
      if (op.pathKey) delete input[op.pathKey]
      expect(args.shift()).toEqual(input)
    }
    expect(args).toHaveLength(1)
    if (op.write) expect(args[0]).toMatchObject({ idempotencyKey: expect.any(String) })
    else expect(args[0]).not.toHaveProperty('idempotencyKey')
  })

  it('registers only the requested toolset and declared provider capabilities', () => {
    const { tools, knowledge, remove, provider } = fixture()
    const names = (level: Toolset) => tools(level).map(t => t.name)
    expect(names('read')).toEqual(operations.filter(op => !op.write).map(op => op.tool))
    expect(names('write')).not.toContain('knowledge_space_delete')
    expect(names('admin')).toHaveLength(operations.length)
    remove()
    expect(names('admin')).toEqual([])
    knowledge.registerProvider({ ...provider, handlers: { search: provider.handlers.search } })
    expect(names('admin')).toEqual(['knowledge_search'])
  })

  it('refuses a second provider and rejects stale tool handles after unload', async () => {
    const { call, knowledge, remove, provider, invoke } = fixture()
    expect(() => knowledge.registerProvider({ ...provider, id: 'second' })).toThrow()
    expect(knowledge.supports('search')).toBe(true)
    remove()
    await expect(call('space_list', {})).rejects.toThrow()
    expect(invoke).not.toHaveBeenCalled()
  })

  it('rolls back failed tool installation and permits a clean registration', () => {
    const { knowledge, remove, provider } = fixture()
    remove()
    const observed: boolean[] = []
    knowledge.onChange(() => { observed.push(knowledge.supports('search')) })
    const stop = knowledge.onChange(() => { if (knowledge.supports('search')) throw new Error('tool name conflict') })
    expect(() => knowledge.registerProvider(provider)).toThrow()
    expect(knowledge.supports('search')).toBe(false)
    expect(observed).toEqual([true, false])
    stop()
    const release = knowledge.registerProvider(provider)
    expect(knowledge.supports('search')).toBe(true)
    release()
    expect(knowledge.supports('search')).toBe(false)
  })

  it('blocks identity injection, cross-session calls, cancellation and missing bindings', async () => {
    const { call, release, invoke } = fixture()
    await expect(call('search', { query: 'x', userAssertion: 'forged' })).rejects.toThrow()
    await expect(call('space_list', {}, undefined, {} as Agent)).rejects.toThrow()
    await expect(call('space_list', {}, AbortSignal.abort())).rejects.toThrow()
    release()
    await expect(call('space_list', {})).rejects.toThrow()
    expect(invoke).not.toHaveBeenCalled()
  })

  it('uses the session and tool call for identity and stable mutation keys', async () => {
    const { call, invoke } = fixture()
    invoke.mockResolvedValue({ documentId: 'doc', name: 'doc', knowledgeSpaceId: 's' })
    for (let i = 0; i < 2; i++) await call('document_update', { documentId: 'doc', metadata: { custom: [1, 'a'] } })
    expect(invoke.mock.calls[0]![0]).toMatchObject({ identity: { sessionId: 'session', principalId: 'alice' }, toolCallId: 'call' })
    expect(invoke.mock.calls[0]).toEqual([expect.anything(), 'doc', { metadata: { custom: [1, 'a'] } }, expect.objectContaining({ idempotencyKey: expect.any(String) })])
    expect(invoke.mock.calls[1]![3]).toMatchObject({ idempotencyKey: (invoke.mock.calls[0]![3] as {idempotencyKey: string}).idempotencyKey })
  })

  it('only accepts business file references and never lists session attachments', async () => {
    const { call, tools, invoke } = fixture()
    invoke.mockResolvedValue(samples.uploadDocument)
    expect(tools('admin').some(tool => tool.name === 'knowledge_attachment_list')).toBe(false)
    const input = { knowledgeSpaceId: 'd', attachmentId: 'same', attachmentName: 'other.txt' }
    await expect(call('document_upload', input)).rejects.toThrow()
    await expect(call('document_upload', { ...input, fileResourceId: 'file' })).rejects.toThrow()
    await expect(call('document_replace', { documentId: 'doc' })).rejects.toThrow()
    expect(invoke).not.toHaveBeenCalled()
    await call('document_upload', { knowledgeSpaceId: 'd', fileResourceId: 'file' })
    expect(invoke.mock.calls[0]?.[2]).toEqual({ fileResourceId: 'file' })
  })

  it('restricts structured and rendered download results for custom providers', async () => {
    const { call, tools, invoke } = fixture()
    const result = { documentId: 'd', fileName: 'd.txt', downloadAvailable: true as const }
    invoke.mockResolvedValueOnce({ ...result, downloadUrl: 'signed-url', token: 'secret' })
    const value = await call('document_download', { documentId: 'd' })
    expect(value).toEqual(result)
    const tool = tools('read').find(t => t.name === 'knowledge_document_download')!
    expect(tool.output.render({}, value as typeof result)).toEqual([{ type: 'text', text: JSON.stringify(result) }])
  })

  it('checks custom provider resource IDs and projects only declared result fields', async () => {
    const { call, invoke } = fixture()
    invoke.mockResolvedValueOnce({ hits: [], internal: 'hidden', downloadUrl: 'signed-url' })
    await expect(call('search', { query: 'q' })).resolves.toEqual({ hits: [] })
    invoke.mockResolvedValueOnce(samples.requestDownload)
    await expect(call('document_download', { documentId: 'another' })).rejects.toThrow('Knowledge request failed')
  })

  it('resolves the current identity and provider on every new call', async () => {
    const { knowledge, services, businessIdentity, remove, release, invoke } = fixture()
    const context = { credentials: services.credentials, sessionId: 'session', requestId: 'r', toolCallId: 't', signal: AbortSignal.timeout(5000) }
    const run = () => knowledge.execute(context, 'search', { query: 'x' })
    await expect(run()).resolves.toEqual({ hits: [] })
    release()
    await expect(run()).rejects.toMatchObject({ status: 401 })
    const renew = () => businessIdentity.bindSession({
      sessionId: 'session', principalId: 'alice', userAssertion: 'renewed-assertion', expiresAtEpochSeconds: Math.floor(Date.now()/1000) + 300,
    })
    renew()
    await run()
    expect(invoke.mock.calls[1]![0].identity.userAssertion).toBe('renewed-assertion')
    businessIdentity.revokeSession('session')
    await expect(run()).rejects.toMatchObject({ status: 401 })
    renew()
    remove()
    await expect(run()).rejects.toThrow('Knowledge provider unavailable')
    expect(invoke).toHaveBeenCalledTimes(2)
  })

  it('rejects assertion echoes and credential values in custom provider results', async () => {
    const { call, invoke } = fixture()
    for (const place of ['content', 'key', 'value']) {
      invoke.mockImplementationOnce(async context => {
        const assertion = context.identity.userAssertion
        const token = (await context.credentials.resolve(credentialRef('TOKEN')))!.value
        const metadata = place === 'key' ? { ['x-' + assertion]: 'value' } : { nested: ['Bearer ' + token] }
        return { hits: [{ documentId: 'd', citationId: 'c', content: place === 'content' ? 'echo ' + assertion : 'ok',
          ...(place !== 'content' && { metadata }) }] }
      })
      await expect(call('search', { query: 'q' })).rejects.toMatchObject({ message: 'Knowledge request failed' })
    }
  })

  it('projects only public fields in nested extension results', async () => {
    const { call, invoke } = fixture()
    const chunk = { chunkId: 'b', documentId: 'd', content: 'public' }
    invoke.mockResolvedValueOnce({ items: [{ ...chunk, downloadUrl: 'internal' }], token: 'private' })
    await expect(call('chunk_list', { documentId: 'd' })).resolves.toEqual({ items: [chunk] })
    invoke.mockResolvedValueOnce({ items: [chunk] })
    await expect(call('chunk_list', { documentId: 'wrong' })).rejects.toThrow('Knowledge request failed')
  })

  it('isolates public metadata from changes to the original result', async () => {
    const { call, invoke } = fixture()
    const metadata = { authorization: 'public', tags: ['first'] }
    invoke.mockResolvedValueOnce({ hits: [{ documentId: 'd', citationId: 'c', content: 'text', metadata }] })
    const value = await call('search', { query: 'q' })
    metadata.tags.push('later')
    expect(value).toEqual({ hits: [{ documentId: 'd', citationId: 'c', content: 'text',
      metadata: { authorization: 'public', tags: ['first'] } }] })
  })

  it('filters structure nodes and rejects results from other resources', async () => {
    const { call, invoke } = fixture()
    const node = { nodeId: 'n', title: 'chapter', content: 'body' }
    invoke.mockResolvedValueOnce({ nodes: [{ ...node, downloadUrl: 'private', internal: 'hidden' }] })
    await expect(call('structure_get', { documentId: 'd' })).resolves.toEqual({ nodes: [node] })
    invoke.mockResolvedValueOnce({ nodes: [{ nodeId: 'n' }] })
    await expect(call('structure_get', { documentId: 'd' })).rejects.toThrow('Knowledge request failed')
    invoke.mockResolvedValueOnce(samples.getChunk)
    await expect(call('chunk_get', { chunkId: 'another' })).rejects.toThrow('Knowledge request failed')
    invoke.mockResolvedValueOnce(samples.parseDocument)
    await expect(call('document_parse', { documentId: 'another' })).rejects.toThrow('Knowledge request failed')
  })

  it('never falls back to a direct request or exposes provider diagnostics', async () => {
    const { call, invoke } = fixture()
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    invoke.mockRejectedValueOnce(new Error('private diagnostic'))
    await expect(call('search', { query: 'x' })).rejects.toMatchObject({ message: 'Knowledge request failed' })
    expect(fetch).not.toHaveBeenCalled()
  })
})
