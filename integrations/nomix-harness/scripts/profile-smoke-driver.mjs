import { operations } from '@nomix-ai/nomix-ragflow/manifest'
import assert from 'node:assert/strict'
import { realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context, symbols } from '@nomix-ai/nomix-harness/plugin'
import { AgentRegistry } from '@nomix-ai/nomix-harness/plugin/agent'
import { AgentLoop } from '@nomix-ai/nomix-harness/plugin/agent-loop'
import { SessionId } from '@nomix-ai/nomix-harness/plugin/session'
import { credentialRef } from '@nomix-ai/nomix-harness/plugin/credentials'
import { ToolCallId } from '@nomix-ai/nomix-harness/plugin/llm'

export const name = 'ragflow-profile-smoke-driver'
export const inject = ['businessIdentity', 'agents', 'agentLoop', 'tools', 'credentials', 'spillStore', 'systemPrompt', 'loader', 'appReady', 'appExit']
const readTools = ['space_list','space_get','document_list','document_get','source_read','search'].map(name => 'knowledge_' + name).sort()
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

async function exerciseManagement(call, user, other, documentId) {
  const foreign = { documentId: other + '-doc' }
  for (const action of ['disable', 'enable', 'parse', 'stop', 'reindex']) {
    await call('document_' + action, foreign, true)
  }
  await call('document_replace', { ...foreign, fileResourceId: user + '-replacement' }, true)
  await call('space_update', { knowledgeSpaceId: other, name: 'denied' }, true)
  await call('space_delete', { knowledgeSpaceId: other }, true)
  await call('chunk_list', foreign, true)
  await call('chunk_create', { ...foreign, content: 'denied' }, true)
  await call('chunk_update', { chunkId: other + '-chunk', content: 'denied' }, true)
  await call('chunk_delete', { chunkId: other + '-chunk' }, true)
  const name = user + '-' + crypto.randomUUID()
  const { spaceId: knowledgeSpaceId } = await call('space_create', { name })
  assert.equal((await call('space_get', { knowledgeSpaceId })).name, name)
  await call('space_update', { knowledgeSpaceId, name: name + '-edited' })
  assert.equal((await call('space_get', { knowledgeSpaceId })).name, name + '-edited')
  assert.equal((await call('space_delete', { knowledgeSpaceId })).status, 'SUCCEEDED')
  const doc = { documentId }
  const renamed = user + '-edited.txt'
  assert.equal((await call('document_update', { ...doc, name: renamed })).name, renamed)
  assert.equal((await call('document_disable', doc)).status, '0')
  assert.equal((await call('document_enable', doc)).status, '1')
  const task = await call('document_reindex', doc)
  assert.equal(task.status, 'RUNNING')
  const ref = { operationId: task.operationId }
  assert.equal((await call('operation_cancel', ref)).status, 'CANCELLED')
  assert.equal((await call('operation_get', ref)).status, 'CANCELLED')
  const retry = await call('operation_retry', ref)
  assert.equal(retry.parentOperationId, task.operationId)
  assert.notEqual(retry.operationId, task.operationId)
  assert.equal((await call('operation_get', { operationId: retry.operationId })).status, 'RUNNING')
  assert.equal((await call('document_stop', doc)).status, 'STOPPED')
  assert.equal((await call('operation_get', { operationId: retry.operationId })).status, 'STOPPED')
  await call('document_replace', { ...doc, fileResourceId: other + '-replacement' }, true)
  assert.equal((await call('document_replace', { ...doc, fileResourceId: user + '-replacement' })).status, 'SUCCEEDED')
  assert.equal((await call('document_parse', doc)).status, 'COMPLETED')
  assert.deepEqual((await call('structure_get', doc)).nodes, [])
  const list = async () => (await call('chunk_list', doc)).items.map(item => item.content).sort()
  const original = user + ' replacement'
  assert.deepEqual(await list(), [original])
  const content = user + ' added'
  const { chunkId } = await call('chunk_create', { ...doc, content })
  assert.deepEqual(await list(), [original, content].sort())
  const edited = user + ' edited'
  await call('chunk_update', { chunkId, content: edited })
  assert.deepEqual(await list(), [original, edited].sort())
  await call('chunk_delete', { chunkId })
  assert.deepEqual(await list(), [original])
  assert.equal((await call('document_delete', doc)).status, 'SUCCEEDED')
}

async function liveRound(ctx, agent, round) {
  const identities = JSON.parse(process.env.PROFILE_IDENTITIES)
  const [user, other] = round === 0 ? ['alice', 'bob'] : ['bob', 'alice']
  const successful = new Set()
  let serial = 0
  const bind = userAssertion => ctx.businessIdentity.bindSession({
    sessionId: agent.id, principalId: user, userAssertion, expiresAtEpochSeconds: Math.floor(Date.now() / 1000) + 300,
  })
  const call = async (name, input, deny = false) => {
    const result = await ctx.tools.execute({ agent, name: 'knowledge_' + name, arguments: { input },
      callId: ToolCallId('live-' + round + '-' + serial++), signal: AbortSignal.timeout(60000) })
    assert.equal(result.isError, deny, name + ': ' + JSON.stringify(result.error))
    const serialized = JSON.stringify(result)
    assert.ok(!serialized.includes(other + '-marker'))
    assert.ok(!serialized.includes(identities.assertions[round]) && !serialized.includes(process.env.PROFILE_SMOKE_SERVICE_TOKEN))
    if (name === 'document_download') assert.doesNotMatch(serialized, /downloadUrl|https?:\/\//i)
    if (!deny) successful.add('knowledge_' + name)
    return result.value
  }
  await call('space_list', {}, true)
  if (!round) {
    for (const invalid of [identities.revoked, identities.wrongSession, identities.expired]) {
      bind(invalid)
      await call('space_list', {}, true)
    }
  }
  const release = bind(identities.assertions[round])
  const switchOwner = () => ctx.businessIdentity.bindSession({
    sessionId: agent.id, principalId: other, userAssertion: identities.assertions[1 - round],
    expiresAtEpochSeconds: Math.floor(Date.now() / 1000) + 300,
  })
  assert.throws(switchOwner, { code: 'KNOWLEDGE_FORBIDDEN', status: 403 })
  const spaces = await call('space_list', {})
  assert.deepEqual(spaces.items.map(s => s.spaceId).sort(), [user, 'public'].sort())
  assert.equal(spaces.pagination.totalItems, 2)
  const docs = await call('document_list', { knowledgeSpaceId: user })
  assert.deepEqual(docs.items.map(d => d.documentId), [user + '-doc'])
  assert.equal((await call('document_get', { documentId: user + '-doc' })).spaceId, user)
  const result = await call('search', { query: 'marker' })
  assert.deepEqual(result.hits.map(row => row.content).sort(), [user + '-marker', 'public-marker'].sort())
  const chunkId = user + '-chunk'
  assert.deepEqual(await call('chunk_get', { chunkId }), { chunkId, documentId: user + '-doc', content: user + '-marker' })
  const citation = await call('source_read', { citationId: user + '-cite' })
  assert.equal(citation.matchedContent, user + '-marker')
  await call('space_get', { knowledgeSpaceId: other }, true)
  await call('document_list', { knowledgeSpaceId: other }, true)
  await call('document_get', { documentId: other + '-doc' }, true)
  await call('document_download', { documentId: other + '-doc' }, true)
  await call('document_update', { documentId: other + '-doc', name: 'denied' }, true)
  await call('document_delete', { documentId: other + '-doc' }, true)
  await call('structure_get', { documentId: other + '-doc' }, true)
  await call('chunk_get', { chunkId: other + '-chunk' }, true)
  for (const action of ['get', 'cancel', 'retry']) await call('operation_' + action, { operationId: other + '-task' }, true)
  await call('source_read', { citationId: other + '-cite' }, true)
  await call('search', { query: 'marker', knowledgeSpaceIds: [other] }, true)
  await call('search', { query: 'marker', documentIds: [other + '-doc'] }, true)
  assert.equal(ctx.tools.get('knowledge_attachment_list', agent), undefined)
  const fileResourceId = user + '-file'
  await call('document_upload', { knowledgeSpaceId: other, fileResourceId }, true)
  await call('document_upload', { knowledgeSpaceId: user, fileResourceId: other + '-file' }, true)
  const uploaded = await call('document_upload', { knowledgeSpaceId: user, fileResourceId })
  assert.equal(uploaded.documentId, user + '-uploaded')
  const documentId = user + '-doc'
  assert.deepEqual(await call('document_download', { documentId }), { documentId, fileName: user + '.txt', downloadAvailable: true })
  assert.equal((await call('operation_get', { operationId: uploaded.operationId })).status, 'SUCCEEDED')
  await exerciseManagement(call, user, other, uploaded.documentId)
  assert.deepEqual([...successful].sort(), operations.map(op => op.tool).sort())
  console.log('PASS ' + user + ' ' + successful.size + ' successful knowledge tools')
  if (round === 0) {
    // Only the gateway's permissions change. Keep the same session and signed assertion.
    await new Promise(resolve => {
      const onMessage = message => {
        if (message?.type !== 'profile-smoke:revoked') return
        process.off('message', onMessage)
        resolve()
      }
      process.on('message', onMessage)
      process.send({ type: 'profile-smoke:revoke-alice' })
    })
    assert.deepEqual((await call('space_list', {})).items, [])
    assert.deepEqual((await call('search', { query: 'marker' })).hits, [])
    await call('chunk_get', { chunkId }, true)
    await call('source_read', { citationId: user + '-cite' }, true)
    await call('document_download', { documentId }, true)
    await call('operation_get', { operationId: uploaded.operationId }, true)
  }
  release()
  assert.throws(switchOwner, { code: 'KNOWLEDGE_FORBIDDEN', status: 403 })
  await call('space_list', {}, true)
  console.log('PASS Harness -> authenticated Gateway -> SDK -> RAGFlow: ' + user + ' scope, citations and cross-user denials')
}

async function checkCustomProvider(ctx, agent) {
  const knowledge = agent.ctx.get('knowledge', true)
  const assertion = JSON.parse(process.env.PROFILE_IDENTITIES).assertions[1]
  const token = process.env.PROFILE_SMOKE_SERVICE_TOKEN
  const bind = () => ctx.businessIdentity.bindSession({
    sessionId: agent.id, principalId: 'bob', userAssertion: assertion, expiresAtEpochSeconds: Math.floor(Date.now() / 1000) + 60,
  })
  const direct = () => knowledge.execute({ sessionId: agent.id, credentials: ctx.credentials, toolCallId: 'direct',
    requestId: 'direct', signal: AbortSignal.timeout(5000) }, 'search', { query: 'public' })
  const calls = []
  const remove = knowledge.registerProvider({
    id: 'custom',
    handlers: {
      async search(operation, { query }) {
        const credential = await operation.credentials.resolve(credentialRef('PROFILE_SMOKE_SERVICE_TOKEN'))
        assert.ok(credential.value === token && operation.identity.userAssertion === assertion)
        calls.push(query)
        const content = query === 'assertion' ? operation.identity.userAssertion : 'public'
        const metadata = query === 'credential' ? { nested: ['Bearer ' + credential.value] } : { authorization: 'public' }
        return { hits: [{ documentId: 'd', citationId: 'c', content, metadata, internal: 'private-field' }] }
      },
    },
  })
  const release = bind()
  try {
    for (const query of ['public', 'assertion', 'credential']) {
      const result = await ctx.tools.execute({ agent, name: 'knowledge_search', arguments: { input: { query } },
        callId: ToolCallId('custom-' + query), signal: AbortSignal.timeout(5000) })
      assert.equal(result.isError, query !== 'public')
      const serialized = JSON.stringify(result)
      for (const secret of [assertion, token, 'private-field']) assert.ok(!serialized.includes(secret))
      if (query === 'public') assert.equal(result.value.hits[0].metadata.authorization, 'public')
    }
    assert.equal((await direct()).hits[0].content, 'public')
    release()
    await assert.rejects(direct(), { status: 401 })
    assert.deepEqual(calls, ['public', 'assertion', 'credential', 'public'])
  } finally {
    release()
    remove()
  }
  const unbind = bind()
  try {
    await assert.rejects(direct(), /Knowledge provider unavailable/)
  } finally { unbind() }
  console.log('PASS Harness custom provider: assertion and token filtering, identity release and provider removal')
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
    assert.ok(ctx.tools.get('knowledge_space_delete', outside.agent))
    await select('reader')
    const activeRead = process.env.PROFILE_RAGFLOW_LIVE
      ? operations.filter(op => !op.write).map(op => op.tool).sort() : readTools
    assert.deepEqual(await knowledgeTools(outside.agent), activeRead)
    assert.equal(ctx.tools.get('knowledge_space_delete', outside.agent), undefined)
    await select('outside')
    await assertNoTools(outside.agent)
    const runs = []
    for (let round = 0; round < 2; round++) {
      const handle = await ctx.agents.create({ sessionId: SessionId(`${smokeSession}-${round}`), meta: { agentPreset: 'smoke' } })
      handles.push(handle)
      const { agent } = handle
      assert.ok(original(ctx.agents.get(agent.id)) === original(agent), 'registry must return the created Agent')
      assert.ok(agent.ctx instanceof Context)
      for (const key of ['agents', 'tools', 'credentials', 'systemPrompt', 'agentLoop']) {
        assert.ok(original(agent.ctx.get(key, true)) === original(ctx.get(key, true)), `Agent has separate ${key} instance`)
      }

      if (process.env.PROFILE_RAGFLOW_LIVE) {
        runs.push(() => liveRound(ctx, agent, round))
        if (round === 0) continue
        const results = await Promise.allSettled(runs.map(run => run()))
        for (const result of results) if (result.status === 'rejected') throw result.reason
      } else {
        assert.deepEqual(await knowledgeTools(agent), readTools)
        ctx.businessIdentity.bindSession({ sessionId: agent.id, principalId: agent.id, userAssertion: 'user-' + agent.id, expiresAtEpochSeconds: Math.floor(Date.now()/1000) + 60 })
        const result = await ctx.tools.execute({ agent, name: 'knowledge_search', callId: ToolCallId('smoke-' + round), arguments: { input: { query: 'profile smoke' } }, signal: AbortSignal.timeout(5000) })
        assert.equal(result.isError, false, JSON.stringify(result.error))
        assert.deepEqual(result.value.hits, [])
      }
      if (round === 1) {
        if (process.env.PROFILE_RAGFLOW_LIVE) {
          const gateway = entryFor('knowledge-gateway')
          const providerFiber = gateway.fiber
          await ctx.loader.update(gateway.id, { disabled: true })
          await providerFiber.dispose()
          await assertNoTools(agent)
          await checkCustomProvider(ctx, agent)
          await assertNoTools(agent)
        }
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
