import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { RagFlowBusinessClient } from '../lib/src/client.js'
import { baseURL, embedding_model, root, request, accessToken } from './live-instance.mjs'

const c = new RagFlowBusinessClient({ baseURL, accessToken })
const auth = 'Bearer ' + accessToken

async function waitFor(label, read) {
  const deadline = Date.now() + 60000
  do {
    const value = await read()
    if (value) return value
    await delay(500)
  } while (Date.now() < deadline)
  assert.fail('Timeout waiting for ' + label)
}

const dsl = {
  components: {
    begin: { obj: { component_name: 'Begin', params: {} }, downstream: ['message'], upstream: [] },
    message: { obj: { component_name: 'Message', params: { content: ['{sys.query}'] } }, downstream: [], upstream: ['begin'] },
  },
  history: [], retrieval: [], path: [], variables: {},
  globals: { 'sys.query': '', 'sys.user_id': '', 'sys.conversation_turns': 0, 'sys.files': [] },
}
const { data: agent } = await c.agents.create({ title: 'Nomix echo', dsl })
const target = { kind: 'agent', ownerId: agent.id }
const { data: session } = await c.sessions.create(target, { name: 'echo' })
const { data: reply } = await c.sessions.invoke(target, { session_id: session.id, query: 'Nomix echo', STREAM: true, AGENT_ID: 'other' })
assert.equal(reply.event, 'message_end')
assert.equal(reply.data.content, 'Nomix echo')
assert.equal(reply.session_id, session.id)
assert.ok((await c.sessions.get(target, session.id, { include_dsl: true })).data.dsl)

const streaming = await c.sessions.invoke(target, { session_id: session.id, query: 'Nomix streaming', stream: true })
assert.match(await streaming.text(), /Nomix streaming/)
const openai = await c.sessions.invoke(target, { session_id: session.id, 'openai-compatible': true, model: 'agent',
  messages: [{ role: 'user', content: 'Nomix completion' }] })
assert.equal(openai.choices[0].message.content, 'Nomix completion')
console.log('PASS native streaming and OpenAI Agent completion')

async function get(path) {
  const response = await fetch(root + path, { headers: { authorization: auth }, redirect: 'error' })
  const result = await response.json()
  assert.equal(result.code, 0)
  return result.data
}
const pipeline = await get('pipelines/general')
const { data: flow } = await c.agents.create({ title: 'Nomix pipeline', canvas_category: 'dataflow', dsl: pipeline.dsl })
await c.agents.update(flow.id, { dsl: pipeline.dsl })
const [revision] = await get('agents/' + flow.id + '/versions')
const selection = { parse_type: 2, pipeline_id: flow.id, pipeline_version_id: revision.id }
const { data: custom } = await c.datasets.create({ name: 'Custom', ...selection })
assert.equal(custom.pipeline_version_id, revision.id)
assert.equal((await c.datasets.get(custom.id)).data.pipeline_id, flow.id)
const kept = await c.datasets.update(custom.id, { parse_type: 2, pipeline_id: flow.id })
assert.equal(kept.data.pipeline_version_id, revision.id)
const missingVersion = await request('datasets', { name: 'missing', parse_type: 2, pipeline_id: flow.id }, auth)
assert.notEqual(missingVersion.code, 0)
assert.match(missingVersion.message, /version information is missing/i)
console.log('PASS native agent execution, session details and pipeline version requirement')

const { data: { id } } = await c.datasets.create({ name: 'Nomix', parse_type: 1, parser_id: 'general', embedding_model })
assert.equal((await c.datasets.get(id)).data.embedding_model, embedding_model)
const config = { enabled: true, metadata: [{ key: 'category', type: 'string' }], built_in_metadata: [] }
await c.datasets.updateMetadataConfig(id, config)
const { data: saved } = await c.datasets.getMetadataConfig(id)
assert.equal(saved.metadata[0].key, 'category')
await c.datasets.updateMetadataConfig(id, { ...saved, enabled: false })
assert.deepEqual((await c.datasets.getMetadataConfig(id)).data.metadata, saved.metadata)
const content = 'Nomix integration test'
const { data: [doc] } = await c.documents.upload(id, [{ body: new Blob([content]), displayName: 'nomix.txt' }])
assert.equal(await (await c.documents.download(id, doc.id)).text(), content)
const readDocument = async () => (await c.documents.get(id, doc.id)).data.docs[0]
assert.equal((await readDocument()).latest_ingestion_event, null)
const tokenizer = Object.keys(doc.parser_config).find(k => k.startsWith('Tokenizer:'))
assert.ok(tokenizer)
const normalized = await c.documents.update(id, doc.id, { parser_config: { 'Compiler:Missing': { enabled: true } } })
assert.equal(normalized.data.parser_config['Compiler:Missing'], undefined)
await c.documents.update(id, doc.id, {
  parser_config: { [tokenizer]: { search_method: ['full_text', 'embedding'] } },
  meta_fields: { category: 'policy' },
})
assert.equal((await c.documents.startParse(id, [doc.id])).data.success_count, 1)
await waitFor('ingestion', async () => {
  const document = await readDocument()
  assert.notEqual(document.ingestion_status, 'FAILED')
  return document.ingestion_status === 'COMPLETED' && document.chunk_count > 0
})
console.log('PASS metadata configuration, upload, download, parser overrides and ingestion')

const { data: { chunks: [chunk] } } = await c.chunks.list(id, doc.id)
const search = async value => (await c.retrieval.search({
  question: 'Nomix', dataset_ids: [id], document_ids: [doc.id], vector_similarity_weight: 1,
  metadata_condition: { logic: 'and', conditions: [{ name: 'category', comparison_operator: 'is', value }] },
})).data
const matches = await waitFor('vector index', async () => (await search('policy')).chunks[0])
assert.equal(matches.document_id, doc.id)
assert.equal(matches.content, content)
assert.equal((await search('unrelated')).total, 0)
const path = 'datasets/' + id + '/documents/' + doc.id + '/chunks/' + chunk.id
const enterprise = await request(path, { expected_version: 1, content }, auth, 'PATCH')
assert.equal(enterprise.code, 101)
assert.match(enterprise.message, /enterprise edition/i)
assert.equal((await c.chunks.update(id, doc.id, chunk.id, { available: true })).data.status, 'processing')
console.log('PASS scoped vector retrieval, metadata exclusion and OSS chunk update')

const group = (await c.templateGroups.create({ name: 'Test group', templates: [{ name: 'Graph', kind: 'graph' }] })).data
assert.equal(group.templates[0].name, 'Test group')
assert.equal(group.templates[0].kind, 'graph')
await c.templateGroups.update(group.id, { name: 'Updated group' })
const updatedGroup = (await c.templateGroups.get(group.id)).data
assert.equal(updatedGroup.name, 'Updated group')
assert.equal(updatedGroup.templates[0].id, group.templates[0].id)
assert.equal(updatedGroup.templates[0].name, 'Test group')
await c.templateGroups.delete(group.id)
console.log('PASS template group creation and partial update')

const { data: chat } = await c.chats.create({ name: 'Nomix' })
const sort = ['name:asc', 'create_time:desc']
assert.ok((await c.chats.list({ sort })).data.chats.some(row => row.id === chat.id))
const agents = await c.agents.list({ canvas_category: ['agent_canvas', 'compilation_template_group'], sort })
assert.ok(agents.data.canvas.some(row => row.id === agent.id))
const filters = await c.agents.list({ type: 'filter', canvas_category: 'agent_canvas' })
assert.ok(filters.data.filter.owner.length > 0)
const disposable = (await c.chats.create({ name: 'Duplicate ID test' })).data
const removed = await c.chats.batchDelete([disposable.id, disposable.id])
assert.equal(removed.data.success_count, 1)
assert.match(removed.data.errors[0], /Duplicate chat ids/)
console.log('PASS sorting, Agent category filters and partial batch deletion')
const { data: dialog } = await c.sessions.create({ kind: 'chat', ownerId: chat.id }, { name: 'Nomix' })
const { data: memory } = await c.memories.create({ name: 'Nomix', memory_type: ['raw'], embd_id: embedding_model, llm_id: 'unused-for-raw' })
const memory_id = memory.id
await c.memoryMessages.create({
  memory_id: [memory_id], agent_id: chat.id, session_id: dialog.id, user_id: 'qa',
  user_input: 'Nomix test', agent_response: 'Nomix response',
})
const query = { memory_id, query: 'Nomix', user_id: 'qa' }
const message = await waitFor('memory search', async () => (await c.memoryMessages.search(query)).data[0])
assert.equal(message.user_id, 'qa')
assert.match(message.message_id, /^\d+$/u)
assert.equal(message.source_id, '0')
assert.equal((await c.memoryMessages.search({ ...query, user_id: 'other' })).data.length, 0)
assert.equal((await c.memoryMessages.recent({ memory_id, session_id: dialog.id })).data[0].message_id, message.message_id)
assert.equal((await c.memoryMessages.list(memory_id)).data.messages.message_list[0].message_id, message.message_id)
const detail = await c.memoryMessages.get(memory_id, message.message_id)
assert.match(detail.data.content, /Nomix response/)
await c.memoryMessages.setStatus(memory_id, message.message_id, false)
await c.memoryMessages.delete(memory_id, message.message_id)
console.log('PASS chat sessions, raw memory write, list, recent, scoped search and integer IDs')
