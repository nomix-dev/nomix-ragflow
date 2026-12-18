import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// This test creates a temporary tenant. Dispose of the isolated instance after the run.
const baseURL = process.env.NOMIX_TEST_RAGFLOW_URL
assert.match(baseURL ?? '', /^http:\/\/127\.0\.0\.1:\d+$/u, 'Provide a disposable local RAGFlow instance')
const embedding_model = process.env.NOMIX_TEST_EMBEDDING
assert.ok(embedding_model, 'Provide a configured embedding model')
const root = baseURL + '/api/v1/'
const version = await (await fetch(root + 'system/version')).json()
assert.equal(version.data.version, 'v1.1.0')

async function request(path, body, authorization, method = 'POST') {
  const headers = { 'Content-Type': 'application/json' }
  if (authorization) headers.Authorization = authorization
  const options = { method, headers, body: JSON.stringify(body), redirect: 'error' }
  const response = await fetch(root + path, options)
  return { ...await response.json(), authorization: response.headers.get('authorization') }
}

const account = await request('users', { email: randomUUID() + '@example.com', nickname: 'nomixqa', password: randomUUID() + 'Aa!' })
assert.equal(account.code, 0)
assert.ok(account.authorization)
const key = await request('system/tokens', {}, account.authorization)
assert.equal(key.code, 0)
const accessToken = key.data.token
export { baseURL, embedding_model, root, request, accessToken }
