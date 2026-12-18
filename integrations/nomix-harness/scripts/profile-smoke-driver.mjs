import assert from 'node:assert/strict'
import { realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context, symbols } from '@nomix-ai/nomix-harness/plugin'
import { AgentRegistry } from '@nomix-ai/nomix-harness/plugin/agent'
import { AgentLoop } from '@nomix-ai/nomix-harness/plugin/agent-loop'
import { SessionId } from '@nomix-ai/nomix-harness/plugin/session'
import { ToolCallId } from '@nomix-ai/nomix-harness/plugin/llm'
import { createUserMessage } from '@nomix-ai/nomix-harness/plugin/llm'

export const name = 'ragflow-profile-smoke-driver'
export const inject = ['agents', 'agentLoop', 'tools', 'attachments', 'credentials', 'spillStore', 'systemPrompt', 'loader', 'appReady', 'appExit']
const readTools = ['dataset_list','dataset_get','document_list','document_get','document_download','search','structure_get','chunk_list','chunk_get'].map(name => 'knowledge_' + name).sort()
export const smokeSession = 'ragflow-profile-smoke'
// FiberState is a const enum; Harness's Loader fixtures use its ACTIVE wire value.
const FIBER_ACTIVE = 2
const original = value => value?.[symbols.original] ?? value

async function installedArtifacts() {
  const require = createRequire(import.meta.url)
  const profileRequire = createRequire(join(process.env.PROFILE_SMOKE_DIRECTORY, 'package.json'))
  assert.equal(await realpath(require.resolve('@nomix-ai/nomix-ragflow/package.json')), await realpath(profileRequire.resolve('@nomix-ai/nomix-ragflow/package.json')), 'driver must import the profile tarball')
  assert.equal(await realpath(fileURLToPath(import.meta.resolve('@nomix-ai/nomix-ragflow/plugin'))), await realpath(profileRequire.resolve('@nomix-ai/nomix-ragflow/plugin')))
}

async function liveRound(ctx, agent, round) {
  let serial = 0
  const call = async (name, args) => {
    const result = await ctx.tools.execute({ agent, name: 'knowledge_' + name, arguments: args,
      callId: ToolCallId('live-' + round + '-' + serial++), signal: AbortSignal.timeout(60_000) })
    assert.equal(result.isError, false, name + ': ' + JSON.stringify(result.error))
    return result.value
  }
  const embedding_model = process.env.NOMIX_TEST_EMBEDDING
  const { data: dataset } = await call('dataset_create', { name: 'Harness-' + round, parse_type: 1, parser_id: 'general', embedding_model })
  const dataset_id = dataset.id
  assert.equal((await call('dataset_get', { dataset_id })).data.embedding_model, embedding_model)
  const name = 'Renamed-' + round
  await call('dataset_update', { dataset_id, name })
  assert.equal((await call('dataset_get', { dataset_id })).data.name, name)
  const text = 'Nomix Harness integration test round ' + round
  const attachment = await ctx.attachments.saveFile({ name: 'test.txt', data: Buffer.from(text) })
  const other = await ctx.attachments.saveFile({ name: 'other.txt', data: Buffer.from(text) })
  assert.equal(other.attachmentId, attachment.attachmentId)
  agent.session.append('user/message', createUserMessage({ content: [{ type: 'file', attachment: other }, { type: 'file', attachment }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  const file = (await call('attachment_list', {})).find(item => item.name === attachment.name)
  const denied = await ctx.tools.execute({ agent, name: 'knowledge_document_upload', arguments: { dataset_id, attachment_id: 'not-in-this-session', name: file.name },
    callId: ToolCallId('denied-' + round), signal: AbortSignal.timeout(5000) })
  assert.equal(denied.isError, true)
  assert.equal(file.attachmentId, attachment.attachmentId)
  const { data: [doc] } = await call('document_upload', { dataset_id, attachment_id: file.attachmentId, name: file.name })
  assert.equal(doc.name, file.name)
  const target = { dataset_id, document_id: doc.id }
  await call('document_update', { ...target, name: 'updated.txt' })
  const listed = await call('document_list', { dataset_id, ids: [doc.id] })
  assert.equal(listed.data.docs[0].name, 'updated.txt')
  const downloaded = await call('document_download', target)
  assert.equal(downloaded.attachmentId, attachment.attachmentId)
  assert.equal((await call('document_parse', { dataset_id, document_ids: [doc.id] })).data.success_count, 1)
  for (let attempt = 0; ; attempt++) {
    const state = (await call('document_get', target)).data.docs[0].ingestion_status
    assert.notEqual(state, 'FAILED')
    if (state === 'COMPLETED') break
    assert.ok(attempt < 60, 'Ingestion timeout')
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  const stopped = await call('document_stop', { dataset_id, document_ids: [doc.id] })
  assert.equal(stopped.data.success_count, 0)
  assert.equal(stopped.data.errors.length, 1)
  assert.equal((await call('structure_get', target)).data.total_entities, 0)
  const result = await call('search', { question: 'Nomix Harness', dataset_ids: [dataset_id], document_ids: [doc.id], vector_similarity_weight: 1 })
  assert.equal(result.data.chunks[0].content, text)
  assert.equal(result.data.chunks[0].document_id, doc.id)
  const [chunk] = (await call('chunk_list', target)).data.chunks
  assert.equal(chunk.content, text)
  const source = { ...target, chunk_id: chunk.id }
  assert.equal((await call('chunk_get', source)).data.doc_id, doc.id)
  assert.equal((await call('chunk_update', { ...source, available: true })).data.status, 'processing')
  const created = await call('chunk_create', { ...target, content: 'extra ' + round })
  assert.equal(created.data.status, 'processing')
  const extra = created.data.chunk.id
  assert.ok(extra)
  for (let attempt = 0; ; attempt++) {
    const rows = (await call('chunk_list', target)).data.chunks
    if (rows.some(row => row.id === extra)) break
    assert.ok(attempt < 60, 'Chunk indexing timeout')
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  assert.equal((await call('chunk_delete', { ...target, chunk_id: extra })).data.deleted_count, 1)
  await call('document_delete', target)
  await call('dataset_delete', { dataset_id })
  assert.equal((await call('dataset_list', {})).data.some(d => d.id === dataset_id), false)
  console.log('PASS Harness -> Nomix SDK -> RAGFlow v1.1.0: dataset, upload, download, ingestion, chunks, vector search and deletion', round)
}

export async function auditProfile(ctx) {
  await installedArtifacts()
  assert.ok(ctx instanceof Context, 'driver must share the host Context constructor')
  assert.ok(ctx.agents instanceof AgentRegistry, 'driver must share the host AgentRegistry')
  assert.ok(ctx.agentLoop instanceof AgentLoop, 'real loop factory must be installed')
  const entryFor = id => {
    const rows = [...ctx.loader.entries()].filter(entry => entry.options.id === id)
    assert.equal(rows.length, 1, `expected one Loader entry: ${id}`)
    assert.equal(rows[0].fiber?.state, FIBER_ACTIVE, `inactive Loader entry: ${id}`)
    return rows[0]
  }
  const consumer = entryFor('knowledge')
  assert.ok(consumer.fiber.ctx instanceof Context)
  const knowledgeTools = async agent => (await ctx.systemPrompt.assemble({ scope: agent })).tools.map(tool => tool.name).filter(tool => tool.startsWith('knowledge_')).sort()
  const assertNoTools = async agent => {
    assert.deepEqual(await knowledgeTools(agent), [])
    for (const tool of readTools) assert.ok(ctx.tools.get(tool, agent) === undefined, `leaked tool: ${tool}`)
  }
  const handles = []
  const failures = []
  try {
    const outside = await ctx.agents.create({ sessionId: SessionId(`${smokeSession}-outside`), meta: { agentPreset: 'outside' } })
    handles.push(outside)
    await assertNoTools(outside.agent)
    const select = preset => process.env.PROFILE_RAGFLOW_LIVE
      ? ctx.get('agentPresets', true).select(outside.agent, preset)
      : outside.agent.session.append('agent-preset/selected', { agentPreset: preset })
    await select('manager')
    assert.ok(ctx.tools.get('knowledge_dataset_delete', outside.agent))
    await select('reader')
    assert.deepEqual(await knowledgeTools(outside.agent), readTools)
    assert.equal(ctx.tools.get('knowledge_dataset_delete', outside.agent), undefined)
    await select('outside')
    await assertNoTools(outside.agent)
    for (let round = 0; round < 2; round++) {
      const handle = await ctx.agents.create({ sessionId: SessionId(`${smokeSession}-${round}`), meta: { agentPreset: 'smoke' } })
      handles.push(handle)
      const { agent } = handle
      assert.ok(original(ctx.agents.get(agent.id)) === original(agent), 'registry must return the created Agent')
      assert.ok(agent.ctx instanceof Context)
      for (const key of ['agents', 'tools', 'attachments', 'credentials', 'systemPrompt', 'agentLoop']) {
        assert.ok(original(agent.ctx.get(key, true)) === original(ctx.get(key, true)), `Agent has separate ${key} instance`)
      }

      if (process.env.PROFILE_RAGFLOW_LIVE) {
        await liveRound(ctx, agent, round)
      } else {
        assert.deepEqual(await knowledgeTools(agent), readTools)
        const result = await ctx.tools.execute({ agent, name: 'knowledge_search', callId: ToolCallId('smoke-' + round), arguments: { question: 'profile smoke', dataset_ids: ['test'] }, signal: AbortSignal.timeout(5000) })
        assert.equal(result.isError, false, JSON.stringify(result.error))
        assert.equal(result.value.data.total, 0)
      }
      if (round === 1) {
        const consumerFiber = consumer.fiber
        await ctx.loader.update(consumer.id, { disabled: true })
        assert.equal(consumer.options.disabled, true)
        assert.notEqual(consumerFiber.state, FIBER_ACTIVE, 'Loader must initiate consumer disposal')
        // Entry.update starts disposal without awaiting it; join the same memoized teardown.
        await consumerFiber.dispose()
        await assertNoTools(agent)
      }
      await handle.dispose()
      handles.pop()
    }
    const after = await ctx.agents.create({ sessionId: SessionId(`${smokeSession}-after`), meta: { agentPreset: 'smoke' } })
    handles.push(after)
    await assertNoTools(after.agent)
  } catch (error) { failures.push(error) }
  const disposed = await Promise.allSettled(handles.reverse().map(handle => handle.dispose()))
  failures.push(...disposed.filter(result => result.status === 'rejected').map(result => result.reason))
  if (failures.length === 1) throw failures[0]
  if (failures.length) throw new AggregateError(failures, 'smoke audit/Agent cleanup failed')
  return { rounds: 2, consumerRemoved: true, recreatedWithoutTools: true }
}

export function apply(ctx) {
  assert.equal(typeof process.send, 'function', 'profile smoke requires parent IPC')
  let triggered = false
  let ready = false
  ctx.effect(() => {
    const onMessage = message => {
      if (message?.type === 'profile-smoke:stop') { ctx.appExit(0); return }
      if (message?.type !== 'profile-smoke:trigger') return
      if (!ready || triggered) { ctx.appExit(1); return }
      triggered = true
      void auditProfile(ctx).then(
        checks => process.send({ type: 'profile-smoke:result', ok: true, checks }),
        error => { process.send({ type: 'profile-smoke:result', ok: false, error: error.stack ?? String(error) }); ctx.appExit(1) },
      )
    }
    const onDisconnect = () => ctx.appExit(1)
    process.on('message', onMessage)
    process.on('disconnect', onDisconnect)
    return () => { process.off('message', onMessage); process.off('disconnect', onDisconnect) }
  })
  ctx.effect(() => ctx.appReady.onReady(() => {
    ready = true
    process.send({ type: 'profile-smoke:ready' })
  }))
}
