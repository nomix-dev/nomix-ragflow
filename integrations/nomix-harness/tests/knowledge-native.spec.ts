import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { RagFlowBusinessClient } from '../src/client.js'
import type { Dataset, DocumentList, FilterResult, StructureGraph } from '../src/types.js'

const client = new RagFlowBusinessClient({ baseURL: 'https://native.example', accessToken: 'test' })
const builtin = { name: 'docs', parse_type: 1, parser_id: 'general' } as const

function mockResponses(...data: unknown[]) {
  const requests: unknown[] = []
  vi.stubGlobal('fetch', async (_url: URL, init: RequestInit) => {
    requests.push(init.body && JSON.parse(String(init.body)))
    return Response.json({ code: 0, data: data.shift() })
  })
  return requests
}
afterEach(() => vi.unstubAllGlobals())

describe('Go dataset and document contracts', () => {
  it('requires named nonempty template groups on creation and accepts partial updates', () => {
    type Create = Parameters<typeof client.templateGroups.create>[0]
    type Update = Parameters<typeof client.templateGroups.update>[1]
    type Child = { name: string; kind: string }
    expectTypeOf<{ name: string; templates: [Child] }>().toExtend<Create>()
    expectTypeOf<{ templates: [Child] }>().not.toExtend<Create>()
    expectTypeOf<{ name: string }>().not.toExtend<Create>()
    expectTypeOf<{ name: string; templates: [] }>().not.toExtend<Create>()
    expectTypeOf<{ name: string; templates: [{ kind: string }] }>().not.toExtend<Create>()
    expectTypeOf<{ name: string; templates: [{ name: string }] }>().not.toExtend<Create>()
    expectTypeOf<{ name: string }>().toExtend<Update>()
    expectTypeOf<{ templates: [] }>().not.toExtend<Update>()
  })

  it('preserves null dataset languages without changing create inputs', async () => {
    mockResponses([{ id: 'd', name: 'docs', language: null }])
    const language = (await client.datasets.list()).data?.[0]?.language
    expectTypeOf(language).toEqualTypeOf<string | null | undefined>()
    expectTypeOf<Parameters<typeof client.datasets.create>[0]['language']>().toEqualTypeOf<string | undefined>()
    expect(language).toBeNull()
  })

  it('sends explicit parser selections, versioned pipelines and component-scoped overrides', async () => {
    const pipeline = { parse_type: 2, pipeline_id: 'a'.repeat(32), pipeline_version_id: 'b'.repeat(32) } as const
    const parser_config = { 'Compiler:chapter': { compilation_template_group_id: 'group' } }
    const requests = mockResponses({}, {}, {}, { parser_config: { 'Compiler:chapter': { ...parser_config['Compiler:chapter'], extra: true } } })
    await client.datasets.create(builtin)
    await client.datasets.create({ name: 'custom', language: 'English', ...pipeline })
    await client.datasets.update('d', { description: 'edited', ...pipeline })
    await client.documents.update('d', 'x', { parser_config })
    expect(requests).toEqual([builtin, { name: 'custom', language: 'English', ...pipeline }, { description: 'edited', ...pipeline }, { parser_config }])
  })

  it('lets the server resolve the current pipeline version and returns normalized config unchanged', async () => {
    const selection = { parse_type: 2, pipeline_id: 'a'.repeat(32) } as const
    const parser_config = { 'Compiler:chapter': { enabled: true } }
    const effective = { parser_config: { 'Compiler:actual': { enabled: false } } }
    const requests = mockResponses(effective, effective)
    expect((await client.datasets.update('d', { ...selection, parser_config })).data).toEqual(effective)
    expect((await client.documents.update('d', 'x', { parser_config })).data).toEqual(effective)
    expect(requests).toEqual([{ ...selection, parser_config }, { parser_config }])
  })

  it('selects the filter response and exposes document status and entity counts', async () => {
    const filter = { total: 1, filter: { owner: [] } }
    const docs = { docs: [{ id: 'x', name: 'test', ingestion_status: 'RUNNING', progress: 0.2, latest_ingestion_event: null }], has_active_tasks: true, total: 1 }
    const graph = { templates: [], total_entities: 100, returned_entities: 0 }
    mockResponses(filter, filter, [], docs, graph)
    const a = await client.datasets.list({ type: 'filter' })
    const b = await client.documents.list('d', { type: 'filter' })
    expectTypeOf(a.data).toEqualTypeOf<FilterResult | undefined>()
    expectTypeOf(b.data).toEqualTypeOf<FilterResult | undefined>()
    expect(a.data).toEqual(filter)
    expect(b.data).toEqual(filter)
    expectTypeOf((await client.datasets.list()).data).toEqualTypeOf<Dataset[] | undefined>()
    const document = await client.documents.get('d', 'x')
    expectTypeOf(document.data).toEqualTypeOf<DocumentList | undefined>()
    expect(document.data?.docs[0]?.ingestion_status).toBe('RUNNING')
    expect(document.data?.docs[0]?.latest_ingestion_event).toBeNull()
    const structure = await client.pageIndex.getStructure('d', 'x')
    expectTypeOf(structure.data).toEqualTypeOf<StructureGraph | undefined>()
    expect(structure.data).toEqual(graph)
  })

  it('encodes list filters and preserves the native list shapes', async () => {
    const urls: URL[] = []
    const groups = { groups: [], total: 0 }
    const chunks = { doc: { id: 'x', dataset_id: 'd', ingestion_status: 'COMPLETED' }, chunks: [], total: 0 }
    const data = [[], { docs: [], total: 0, has_active_tasks: false }, chunks, groups]
    vi.stubGlobal('fetch', async (url: URL) => {
      urls.push(url)
      return Response.json({ code: 0, data: data.shift() })
    })
    await client.datasets.list({ sort: 'name:asc,create_time:desc', owner_ids: ['a', 'b'] })
    await client.documents.list('d', { ingestion_status: ['COMPLETED'], 'metadata[topic]': ['one', 'two'] })
    expect((await client.chunks.list('d', 'x', { available: false, chunk_ids: ['a', 'b'] })).data).toEqual(chunks)
    expect((await client.templateGroups.list({ keywords: 'alpha' })).data).toEqual(groups)
    expect(urls[0]!.searchParams.get('sort')).toBe('name:asc,create_time:desc')
    expect(urls[0]!.searchParams.getAll('owner_ids')).toEqual(['a', 'b'])
    expect(urls[1]!.searchParams.getAll('metadata[topic]')).toEqual(['one', 'two'])
    expect(urls[2]!.searchParams.getAll('chunk_ids')).toEqual(['a', 'b'])
    expect(urls[2]!.searchParams.get('available')).toBe('false')
    expect(urls[3]!.searchParams.get('keywords')).toBe('alpha')
  })

  it('preserves omitted, explicit and mixed retrieval scopes and filter forms', async () => {
    const requests = mockResponses()
    const query = { dataset_ids: ['d'], document_ids: ['x'], question: 'q', keywords_similarity_weight: 0.25 }
    const queries = [
      query,
      { ...query, document_ids: [], search_id: 's', meta_data_filter: { method: 'auto' } },
      { ...query, knowledge_compilation_scope: 'dataset' as const },
      { ...query, knowledge_compilation_scope: 'all' as const, metadata_condition: {
        conditions: [{ name: 'topic', comparison_operator: 'empty', value: '' }],
      } },
      { ...query, knowledge_compilation_scope: 'document' as const },
    ]
    for (const input of queries) await client.retrieval.search(input)
    expect(requests).toEqual(queries)
  })

  it('keeps the native upload failure and excludes private details from serialization', async () => {
    const fetcher = vi.fn(async () => Response.json({ code: 500, message: 'secret', data: [{ id: 'ok', name: 'secret' }, { id: 'https://secret' }] }))
    vi.stubGlobal('fetch', fetcher)
    const error = await client.documents.upload('d', ['one', 'two'].map(displayName => ({ body: new Blob(['input']), displayName }))).catch(e => e)
    expect(error).toMatchObject({ code: 500, status: 200, uploadedDocumentIds: ['ok'] })
    expect(error.details).toMatchObject({ message: 'secret', data: [{ id: 'ok', name: 'secret' }, { id: 'https://secret' }] })
    expect(JSON.stringify(error)).not.toContain('secret')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('forwards parse counts, stop details and explicit cancellation scopes', async () => {
    const partial = { success_count: 1, errors: ['not running'] }
    const requests = mockResponses({ success_count: 0 }, partial, { success_count: 2 }, { success_count: 3 })
    expect((await client.documents.startParse('d', ['a'])).data).toEqual({ success_count: 0 })
    expect((await client.documents.stopParse('d', ['a', 'b'])).data).toEqual(partial)
    await client.documents.stopParse('d', { cancel_all: true, run_statuses: ['RUNNING'] })
    await client.documents.stopParse('d', { cancel_all: true })
    expect(requests).toEqual([{ document_ids: ['a'] }, { document_ids: ['a', 'b'] },
      { cancel_all: true, run_statuses: ['RUNNING'] }, { cancel_all: true }])
  })

  it('sends explicit delete_all only when requested', async () => {
    const requests = mockResponses({ success_count: 1, errors: [] }, { deleted: 2 }, { deleted_count: 3 })
    expect((await client.datasets.delete({ delete_all: true })).data).toEqual({ success_count: 1, errors: [] })
    expect((await client.documents.delete('d', { delete_all: true })).data?.deleted).toBe(2)
    expect((await client.chunks.delete('d', 'x', { delete_all: true })).data?.deleted_count).toBe(3)
    expect(() => client.datasets.delete({ delete_all: true, ids: ['d'] } as never)).toThrow(TypeError)
    expect(requests).toEqual([{ delete_all: true }, { delete_all: true }, { delete_all: true }])
  })

  it('forwards metadata updates without synthesizing missing fields', async () => {
    const config = { metadata: [{ key: 'topic', type: 'list' as const }] }
    const requests = mockResponses({ ...config, enabled: true, built_in_metadata: [] })
    expect((await client.datasets.updateMetadataConfig('d', config)).data?.enabled).toBe(true)
    const meta_fields = { topic: [1, 'two'] }
    await client.documents.update('d', 'x', { meta_fields })
    expect(requests).toEqual([config, { meta_fields }])
  })

  it('sends native upload modes, parser options and structure filters', async () => {
    const fetcher = vi.fn(async (_url: URL, _init: RequestInit) => Response.json({ code: 0, data: [] }))
    vi.stubGlobal('fetch', fetcher)
    const parser_config = { table_column_mode: 'manual', table_column_roles: { title: 'indexing' } }
    await client.documents.upload('d', [{ body: new Blob(['data']), displayName: 'file.csv' }],
      { return_raw_files: true, parent_path: 'folder', parser_config })
    await client.documents.uploadWeb('d', { name: 'web', url: 'https://example.org' })
    await client.documents.createEmpty('d', { name: 'empty' })
    await client.pageIndex.getStructure('d', 'x', { keywords: 'sales' })
    const calls = fetcher.mock.calls
    expect(calls.map(([url]) => url.search)).toEqual(['?return_raw_files=true', '?type=web', '?type=empty', '?keywords=sales'])
    const form = calls[0]![1].body as FormData
    expect(form.get('parent_path')).toBe('folder')
    expect(JSON.parse(String(form.get('parser_config')))).toEqual(parser_config)
    expect(Object.fromEntries(calls[1]![1].body as FormData)).toEqual({ name: 'web', url: 'https://example.org' })
    expect(JSON.parse(String(calls[2]![1].body))).toEqual({ name: 'empty' })
  })

  it('retains queued chunk identity and image update mode', async () => {
    const requests = mockResponses({ status: 'processing', chunk: { id: 'k' } }, { status: 'processing' })
    const added = await client.chunks.create('d', 'x', { content: 'text' })
    expect(added.data?.chunk.id).toBe('k')
    const update = { content: 'new', tag_feas: { topic: 0.4 }, image_update_mode: 'remove' as const }
    const edited = await client.chunks.update('d', 'x', 'k', update)
    expect(edited.data?.status).toBe('processing')
    expect(requests[1]).toEqual(update)
  })
})
