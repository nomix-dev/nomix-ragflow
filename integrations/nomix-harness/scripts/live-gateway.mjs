import { operations } from '../lib/plugin/manifest.js'
import assert from 'node:assert/strict'
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'
import { setTimeout as delay } from 'node:timers/promises'
import { RagFlowBusinessClient } from '../lib/src/client.js'

const users = ['alice', 'bob']
const session = index => 'ragflow-profile-smoke-' + index

async function waitFor(label, read) {
  const deadline = Date.now() + 60_000
  do {
    if (await read()) return
    await delay(500)
  } while (Date.now() < deadline)
  assert.fail('Timed out waiting for ' + label)
}

function authentication() {
  const token = randomBytes(32).toString('base64url')
  const key = randomBytes(32)
  const sign = payload => createHmac('sha256', key).update(payload).digest('base64url')
  const now = () => Math.floor(Date.now() / 1000)
  function issue(user, index, exp = now() + 3600) {
    const claims = { sub: user, sid: session(index), exp, jti: randomUUID() }
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
    return payload + '.' + sign(payload)
  }
  const revoked = issue('alice', 0)
  const wrongSession = issue('alice', 1)
  const expired = issue('alice', 0, now() - 1)
  const assertions = users.map((user, index) => issue(user, index))
  function verify(headers) {
    if (headers.authorization !== 'Bearer ' + token) return { error: 'service' }
    const assertion = headers['x-user-assertion'] ?? ''
    const [payload, signature, ...extra] = assertion.split('.')
    const expected = Buffer.from(sign(payload))
    if (extra.length || !signature || Buffer.byteLength(signature) !== expected.length ||
        !timingSafeEqual(Buffer.from(signature), expected)) return { error: 'signature' }
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
    if (claims.sid !== headers['x-harness-session-id']) return { error: 'session' }
    if (claims.exp <= now()) return { error: 'expired' }
    if (assertion === revoked) return { error: 'revoked' }
    return { user: claims.sub }
  }
  return { verify, fixtures: { token, assertions, expired, revoked, wrongSession } }
}

export async function startLiveGateway() {
  const { baseURL, accessToken, embedding_model } = await import('./live-instance.mjs')
  const sdk = new RagFlowBusinessClient({ baseURL, accessToken })
  const resources = []
  const observations = new Set()
  const failures = []
  const { verify, fixtures } = authentication()
  const files = new Map(users.map(owner => [owner + '-file', {
    owner, body: new Blob([(owner + ' selected text. ').repeat(30000)]), displayName: 'selected.txt',
  }]))
  for (const owner of users) files.set(owner + '-replacement', {
    owner, body: new Blob([owner + ' replacement']), displayName: 'replacement.txt',
  })
  const permitted = new Set(users)

  async function seed(spaceId) {
    const name = spaceId + '-' + randomUUID()
    const { data: dataset } = await sdk.datasets.create({ name, parse_type: 1, parser_id: 'general', embedding_model })
    const entry = { spaceId, datasetId: dataset.id, documentId: spaceId + '-doc', citationId: spaceId + '-cite' }
    resources.push(entry)
    const body = new Blob([spaceId + '-marker'])
    const { data: [doc] } = await sdk.documents.upload(dataset.id, [{ body, displayName: spaceId + '.txt' }])
    entry.nativeId = doc.id
    const tokenizer = Object.keys(doc.parser_config).find(key => key.startsWith('Tokenizer:'))
    assert.ok(tokenizer)
    await sdk.documents.update(dataset.id, doc.id, { parser_config: { [tokenizer]: { search_method: ['full_text', 'embedding'] } } })
    assert.equal((await sdk.documents.startParse(dataset.id, [doc.id])).data.success_count, 1)
    await waitFor(spaceId + ' ingestion', async () => {
      const current = (await sdk.documents.get(dataset.id, doc.id)).data.docs[0]
      assert.notEqual(current.ingestion_status, 'FAILED')
      return current.ingestion_status === 'COMPLETED' && current.chunk_count > 0
    })
    await waitFor(spaceId + ' retrieval', async () => (await search([entry], 'marker')).length > 0)
  }

  async function search(scope, question) {
    if (!scope.length) return []
    const { data } = await sdk.retrieval.search({
      question, dataset_ids: scope.map(row => row.datasetId), document_ids: scope.map(row => row.nativeId),
      similarity_threshold: 0, vector_similarity_weight: 1,
    })
    return data.chunks.map(chunk => {
      const source = scope.find(row => row.nativeId === chunk.document_id)
      assert.ok(source, 'RAGFlow returned a document outside the requested scope')
      assert.equal(chunk.content, source.spaceId + '-marker')
      return { spaceId: source.spaceId, documentId: source.documentId, citationId: source.citationId, content: chunk.content }
    })
  }

  function protectedRoutes(id) {
    return [
      'PATCH /spaces/' + id, 'POST /spaces/' + id + ':delete',
      ...['disable', 'enable', 'parse', 'stop', 'reindex', 'replace'].map(action => 'POST /documents/' + id + '-doc:' + action),
      'GET /documents/' + id + '-doc/chunks', 'POST /documents/' + id + '-doc/chunks',
      'PATCH /chunks/' + id + '-chunk', 'DELETE /chunks/' + id + '-chunk',
      'GET /spaces/' + id, 'GET /spaces/' + id + '/documents', 'POST /spaces/' + id + '/documents',
      'GET /documents/' + id + '-doc', 'GET /citations/' + id + '-cite', 'POST /documents/' + id + '-doc:request-download',
      'PATCH /documents/' + id + '-doc', 'POST /documents/' + id + '-doc:delete',
      'GET /documents/' + id + '-doc/structure', 'GET /chunks/' + id + '-chunk',
      'GET /operations/' + id + '-task', 'POST /operations/' + id + '-task:cancel', 'POST /operations/' + id + '-task:retry',
    ]
  }

  // Only the owner's private dataset and the disposable upload participate in writes.
  async function manage(row, route, req, ok, deny) {
    const { datasetId, spaceId: user } = row
    const spaceId = user + '-scratch'
    const documentId = user + '-uploaded'
    const chunkId = user + '-extra'
    const doc = '/documents/' + documentId
    const task = (status, suffix) => ({ documentId, operationId: user + '-' + suffix, status })
    const read = async () => (await sdk.documents.get(datasetId, row.upload)).data.docs[0]
    const chunks = async () => (await sdk.chunks.list(datasetId, row.upload)).data.chunks
    const remove = async id => {
      assert.equal((await sdk.documents.delete(datasetId, [id])).data.deleted, 1)
      assert.ok(!(await sdk.documents.list(datasetId)).data.docs.some(d => d.id === id))
    }
    const start = async () => {
      assert.equal((await sdk.documents.startParse(datasetId, [row.upload])).data.success_count, 1)
      await waitFor('running', async () => (await read()).ingestion_status === 'RUNNING')
    }
    const stop = async () => {
      assert.equal((await sdk.documents.stopParse(datasetId, [row.upload])).data.success_count, 1)
      await waitFor('stopped', async () => (await read()).ingestion_status === 'STOPPED')
    }
    const input = req.headers['content-type'] ? await json(req) : {}
    if (route === 'POST /spaces') {
      const { data } = await sdk.datasets.create({ name: input.name, parse_type: 1, parser_id: 'general', embedding_model })
      row.scratch = data.id
      return ok({ spaceId, name: data.name })
    }
    if (row.scratch && ['GET /spaces/' + spaceId, 'PATCH /spaces/' + spaceId, 'POST /spaces/' + spaceId + ':delete'].includes(route)) {
      if (req.method === 'PATCH') await sdk.datasets.update(row.scratch, { name: input.name })
      if (req.method === 'POST') {
        const { data } = await sdk.datasets.delete([row.scratch])
        assert.equal(data.deleted?.length ?? data.success_count, 1)
        delete row.scratch
        return ok({ spaceId, operationId: user + '-removed', status: 'SUCCEEDED' })
      }
      return ok({ spaceId, name: (await sdk.datasets.get(row.scratch)).data.name })
    }
    if (!row.upload) return deny()
    switch (route) {
      case 'PATCH ' + doc:
      case 'POST ' + doc + ':enable':
      case 'POST ' + doc + ':disable': {
        const patch = req.method === 'PATCH' ? { name: input.name } : { enabled: Number(route.endsWith(':enable')) }
        await sdk.documents.update(datasetId, row.upload, patch)
        const current = await read()
        return ok({ documentId, knowledgeSpaceId: user, name: current.name, status: String(current.status) })
      }
      case 'POST ' + doc + ':parse':
        assert.equal((await sdk.documents.startParse(datasetId, [row.upload])).data.success_count, 1)
        await waitFor('parsed replacement', async () => {
          const current = await read()
          assert.notEqual(current.ingestion_status, 'FAILED')
          return current.ingestion_status === 'COMPLETED' && current.chunk_count > 0
        })
        return ok({ documentId, status: 'COMPLETED' })
      case 'POST ' + doc + ':stop':
        await stop()
        row.retry.status = 'STOPPED'
        return ok({ documentId, status: 'STOPPED' })
      case 'POST ' + doc + ':replace': {
        const file = files.get(input.fileResourceId)
        if (file?.owner !== user) return deny('fileResourceId ' + input.fileResourceId)
        const { data: [next] } = await sdk.documents.upload(datasetId, [file])
        assert.equal(await (await sdk.documents.download(datasetId, next.id)).text(), await file.body.text())
        await remove(row.upload)
        row.upload = next.id
        return ok(task('SUCCEEDED', 'replacement'))
      }
      case 'POST ' + doc + ':reindex':
        await start()
        row.pending = task('RUNNING', 'reindex')
        return ok(row.pending)
      case 'POST /operations/' + user + '-reindex:cancel':
        assert.equal(row.pending.status, 'RUNNING')
        await stop()
        row.pending.status = 'CANCELLED'
        return ok(row.pending)
      case 'GET /operations/' + user + '-reindex':
        return ok(row.pending)
      case 'POST /operations/' + user + '-reindex:retry':
        assert.equal(row.pending.status, 'CANCELLED')
        await start()
        row.retry = { ...task('RUNNING', 'retry'), parentOperationId: row.pending.operationId }
        return ok(row.retry)
      case 'GET /operations/' + user + '-retry':
        return ok(row.retry)
      case 'GET ' + doc + '/structure': {
        const { data } = await sdk.pageIndex.getStructure(datasetId, row.upload)
        assert.equal(data.total_entities, 0)
        return ok({ documentId, nodes: data.templates.flatMap(t => t.entities) })
      }
      case 'GET ' + doc + '/chunks':
        return ok({ documentId, items: (await chunks()).map(c => ({
          documentId, chunkId: c.id === row.extra ? chunkId : user + '-original', content: c.content,
        })) })
      case 'POST ' + doc + '/chunks':
      case 'PATCH /chunks/' + chunkId: {
        if (req.method === 'POST') {
          const { data } = await sdk.chunks.create(datasetId, row.upload, input)
          row.extra = data.chunk.id
        } else {
          assert.equal((await sdk.chunks.update(datasetId, row.upload, row.extra, input)).data.status, 'processing')
        }
        await waitFor('indexed chunk', async () => (await chunks()).some(c => c.id === row.extra && c.content === input.content))
        return ok({ documentId, chunkId, content: input.content })
      }
      case 'DELETE /chunks/' + chunkId:
        assert.equal((await sdk.chunks.delete(datasetId, row.upload, [row.extra])).data.deleted_count, 1)
        await waitFor('deleted chunk', async () => !(await chunks()).some(c => c.id === row.extra))
        return ok({ chunkId })
      case 'POST ' + doc + ':delete':
        await remove(row.upload)
        delete row.upload
        return ok(task('SUCCEEDED', 'deleted'))
      default: return deny()
    }
  }

  async function handle(req, res) {
    const requestId = req.headers['x-request-id']
    const url = new URL(req.url, 'http://localhost')
    const prefix = '/internal/v1/knowledge'
    const path = url.pathname.slice(prefix.length)
    const route = req.method + ' ' + path
    const { user, error } = verify(req.headers)
    function reply(status, data, pagination = null) {
      const code = { 401: 'KNOWLEDGE_UNAUTHENTICATED', 403: 'KNOWLEDGE_FORBIDDEN', 404: 'KNOWLEDGE_NOT_FOUND' }[status]
      const meta = { success: status === 200, requestId, traceId: randomUUID(), timestamp: new Date().toISOString(),
        apiVersion: 'v1', pagination, error: code ? { code, message: 'Forbidden' } : null }
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data, meta }))
    }
    if (!url.pathname.startsWith(prefix + '/')) return reply(404, null)
    assert.ok(requestId && req.headers['x-tool-call-id'])
    if (error) {
      if (route === 'GET /spaces' && req.headers['x-harness-session-id'] === session(0)) observations.add('401 ' + error)
      return reply(401, null)
    }
    assert.ok(req.headers['x-user-assertion'] === fixtures.assertions[users.indexOf(user)], 'Unexpected assertion')
    const allowed = permitted.has(user)
    const scope = resources.filter(row => allowed && (row.spaceId === 'public' || row.spaceId === user))
    function ok(data, pagination) {
      observations.add(user + (allowed ? ' 200 ' : ' empty 200 ') + route)
      return reply(200, data, pagination)
    }
    function deny(reason = route) {
      observations.add(user + ' 403 ' + reason)
      return reply(403, null)
    }
    function list(items) {
      const page = Number(url.searchParams.get('page'))
      const pageSize = Number(url.searchParams.get('pageSize'))
      assert.ok(page > 0 && pageSize > 0)
      const totalItems = items.length
      const totalPages = Math.ceil(totalItems / pageSize)
      return ok({ items: items.slice((page - 1) * pageSize, page * pageSize) }, {
        page, pageSize, totalItems, totalPages, hasNext: page < totalPages,
      })
    }
    if (req.method === 'POST' && path.endsWith('/documents')) {
      const row = scope.find(item => path === '/spaces/' + item.spaceId + '/documents')
      if (!row || row.spaceId !== user) return deny()
      assert.match(req.headers['idempotency-key'], /^[0-9a-f]{64}$/)
      assert.match(req.headers['content-type'], /^application\/json/)
      const { fileResourceId } = await json(req)
      const file = files.get(fileResourceId)
      if (file?.owner !== user) return deny('fileResourceId ' + fileResourceId)
      const { data: [doc] } = await sdk.documents.upload(row.datasetId, [{ body: file.body, displayName: file.displayName }])
      assert.equal(await (await sdk.documents.download(row.datasetId, doc.id)).text(), await file.body.text())
      row.upload = doc.id
      row.operation = { documentId: user + '-uploaded', operationId: user + '-task', status: 'SUCCEEDED' }
      return ok(row.operation)
    }
    if (route === 'POST /search') {
      const { query, knowledgeSpaceIds, documentIds } = await json(req)
      assert.equal(query, 'marker')
      let selected = scope
      for (const [field, ids] of [['spaceId', knowledgeSpaceIds], ['documentId', documentIds]]) {
        if (ids === undefined) continue
        if (!Array.isArray(ids)) return reply(403, null)
        const rejected = ids.filter(id => !scope.some(row => row[field] === id))
        if (rejected.length) return deny(field + ' ' + rejected.join(','))
        selected = selected.filter(row => ids.includes(row[field]))
      }
      if (knowledgeSpaceIds === undefined && documentIds === undefined) {
        assert.deepEqual(selected.map(row => row.spaceId), allowed ? ['public', user] : [])
      }
      const hits = await search(selected, query)
      assert.deepEqual(hits.map(hit => hit.documentId).sort(), selected.map(row => row.documentId).sort())
      return ok({ hits })
    }
    const space = row => ({ spaceId: row.spaceId, name: row.spaceId })
    const document = row => ({ documentId: row.documentId, name: row.spaceId + '.txt' })
    if (route === 'GET /spaces') return list(scope.map(space))
    for (const row of resources) {
      const { spaceId, documentId, citationId } = row
      if (!scope.includes(row)) {
        if (protectedRoutes(spaceId).includes(route)) return deny()
        continue
      }
      if (route === 'GET /spaces/' + spaceId) return ok(space(row))
      if (route === `GET /spaces/${spaceId}/documents`) return list([{ ...document(row), knowledgeSpaceId: spaceId }])
      if (route === 'GET /documents/' + documentId) return ok({ ...document(row), spaceId })
      if (route === 'GET /chunks/' + spaceId + '-chunk') {
        const { data } = await sdk.chunks.list(row.datasetId, row.nativeId)
        assert.equal(data.doc.id, row.nativeId)
        const [chunk] = data.chunks
        assert.equal(chunk.content, spaceId + '-marker')
        return ok({ chunkId: spaceId + '-chunk', documentId, content: chunk.content,
          internalId: chunk.id, downloadUrl: 'https://internal.invalid/example' })
      }
      if (row.operation && route === 'GET /operations/' + row.operation.operationId) return ok(row.operation)
      if (route === 'POST /documents/' + documentId + ':request-download') {
        assert.equal(Number(req.headers['content-length'] ?? 0), 0)
        assert.equal(await (await sdk.documents.download(row.datasetId, row.nativeId)).text(), spaceId + '-marker')
        return ok({ documentId, fileName: spaceId + '.txt', downloadAvailable: true })
      }
      if (route === 'GET /citations/' + citationId) {
        const [hit] = await search([row], 'marker')
        return ok({ documentId, citationId, matchedContent: hit.content })
      }
    }
    const owner = scope.find(item => item.spaceId === user)
    if (!owner) return deny()
    if (req.method !== 'GET') assert.match(req.headers['idempotency-key'], /^[0-9a-f]{64}$/)
    return manage(owner, route, req, ok, deny)
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(error => {
      console.error('Live gateway error', req.method, req.url, error.name, error.code, error.stack?.split('\n').find(line => line.includes('live-gateway.mjs:')))
      failures.push(error)
      res.writeHead(500).end()
    })
  })
  async function close() {
    if (server.listening) {
      const closed = once(server, 'close')
      server.close()
      await closed
    }
    if (resources.length) {
      const ids = resources.flatMap(row => [row.datasetId, row.scratch].filter(Boolean))
      const { data } = await sdk.datasets.delete(ids)
      assert.equal(data.deleted?.length ?? data.success_count, ids.length)
      resources.length = 0
    }
  }
  function assertComplete() {
    if (failures.length) throw new AggregateError(failures, 'Live Gateway failures')
    const expected = ['401 service', '401 signature', '401 expired', '401 session', '401 revoked',
      'alice empty 200 POST /search', 'alice empty 200 GET /spaces', 'alice 403 GET /citations/alice-cite',
      'alice 403 POST /documents/alice-doc:request-download', 'alice 403 GET /operations/alice-task', 'alice 403 GET /chunks/alice-chunk']
    for (const [index, user] of users.entries()) {
      const other = users[1 - index]
      for (const route of ['POST /spaces/' + user + '/documents', 'GET /spaces', `GET /spaces/${user}/documents`, `GET /documents/${user}-doc`,
        'POST /search', 'GET /chunks/' + user + '-chunk', `GET /citations/${user}-cite`, `GET /operations/${user}-task`,
        `POST /documents/${user}-doc:request-download`]) expected.push(user + ' 200 ' + route)
      for (const route of [...protectedRoutes(other), 'spaceId ' + other, 'documentId ' + other + '-doc', 'fileResourceId ' + other + '-file', 'fileResourceId ' + other + '-replacement']) {
        expected.push(user + ' 403 ' + route)
      }
    }
    for (const item of expected) assert.ok(observations.has(item), 'Missing Gateway observation: ' + item)
  }
  try {
    for (const spaceId of ['public', ...users]) await seed(spaceId)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const url = 'http://127.0.0.1:' + server.address().port
    for (const [credential, assertion] of [['untrusted', fixtures.assertions[0]], [fixtures.token, 'tampered']]) {
      const response = await fetch(url + '/internal/v1/knowledge/spaces', { headers: {
        authorization: 'Bearer ' + credential, 'x-user-assertion': assertion,
        'x-harness-session-id': session(0), 'x-tool-call-id': randomUUID(), 'x-request-id': randomUUID(),
      } })
      assert.equal(response.status, 401)
      await response.body.cancel()
    }
    return { url, operations: operations.map(op => op.key), ...fixtures, assertComplete, close, revokeAliceAccess: () => permitted.delete('alice') }
  } catch (error) {
    await close()
    throw error
  }
}
