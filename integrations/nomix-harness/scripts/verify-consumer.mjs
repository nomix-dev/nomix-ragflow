import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [input] = process.argv.slice(2)
if (!input) throw new Error('usage: node scripts/verify-consumer.mjs <tarball>')
const npm = process.platform === 'win32' ? process.execPath : 'npm'
const npmArguments = process.platform === 'win32'
  ? [process.env.npm_execpath ?? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')]
  : []
const directory = await mkdtemp(join(tmpdir(), 'nomix-ragflow-consumer-'))
const options = { cwd: directory, stdio: 'inherit' }
try {
  await writeFile(join(directory, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
  execFileSync(npm, [...npmArguments, 'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', resolve(input)], options)
  await writeFile(join(directory, 'consumer.mjs'), `
import assert from 'node:assert/strict'
import * as sdk from '@nomix-ai/nomix-ragflow'
import { RagFlowBusinessClient } from '@nomix-ai/nomix-ragflow/client'
import { RagFlowApiError } from '@nomix-ai/nomix-ragflow/errors'
import '@nomix-ai/nomix-ragflow/types'

assert.throws(() => import.meta.resolve('@nomix-ai/nomix-harness/package.json'), { code: 'ERR_MODULE_NOT_FOUND' })
const { knowledgeGatewayRoutes, knowledgeGatewaySchemas } = await import('@nomix-ai/nomix-ragflow/knowledge-contract')
const { operations } = await import('@nomix-ai/nomix-ragflow/manifest')
assert.equal(operations.length, Object.keys(knowledgeGatewayRoutes).length)
for (const op of operations) assert.ok(knowledgeGatewaySchemas[op.toolSchema])
assert.equal(sdk.RagFlowBusinessClient, RagFlowBusinessClient)
assert.equal(sdk.RagFlowApiError, RagFlowApiError)
const client = new sdk.RagFlowBusinessClient({ baseURL: 'https://ragflow.example', accessToken: 'synthetic-key' })
globalThis.fetch = async (url, init) => {
  assert.equal(url.href, 'https://ragflow.example/api/v1/datasets?page=2')
  assert.equal(init.headers.get('authorization'), 'Bearer synthetic-key')
  return Response.json({ code: 0, data: [], total: 0 })
}
assert.deepEqual(await client.datasets.list({ page: 2 }), { code: 0, data: [], total: 0 })
`)
  execFileSync(process.execPath, ['consumer.mjs'], options)

  await writeFile(join(directory, 'consumer.ts'), `
import { RagFlowBusinessClient, type RetrievalResult } from '@nomix-ai/nomix-ragflow'
import type { RagFlowBusinessClientOptions } from '@nomix-ai/nomix-ragflow/client'
import type { RetrieveRequest, RagFlowResult, FilterResult } from '@nomix-ai/nomix-ragflow/types'
import type { KnowledgeDocumentDetail, RetrievalRequest } from '@nomix-ai/nomix-ragflow/knowledge-contract'
import type { RagFlowApiError } from '@nomix-ai/nomix-ragflow/errors'

export async function verify(options: RagFlowBusinessClientOptions, input: RetrieveRequest, error: RagFlowApiError) {
  const client = new RagFlowBusinessClient(options)
  const result: RagFlowResult<RetrievalResult> = await client.retrieval.search(input)
  const filters: RagFlowResult<FilterResult> = await client.documents.list('dataset', { type: 'filter' })
  const entries = await client.memoryMessages.list('memory')
  const id: string | undefined = entries.data?.messages.message_list[0]?.message_id
  if (id) await client.memoryMessages.get('memory', id)
  const stream: Response = await client.sessions.invoke({ kind: 'chat', ownerId: 'chat' }, { question: 'hello', stream: true })
  return { result, filters, stream, code: error.code }
}
`)
  const tsc = fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url))
  execFileSync(process.execPath, [tsc, '--strict', '--noEmit', '--target', 'ES2023', '--module', 'NodeNext', 'consumer.ts'], options)
  console.log('Standalone JavaScript and TypeScript SDK consumers passed without Harness')
} finally {
  await rm(directory, { recursive: true, force: true, maxRetries: 3 })
}
