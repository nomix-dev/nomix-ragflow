import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { operations } from '../lib/plugin/manifest.js'
import { inputSchema, isPaged, paginationSchema, responseSchemas } from '../lib/plugin/knowledge-contract.js'

const text = { type: 'string' }
const requiredHeaders = ['X-User-Assertion', 'X-Harness-Session-Id', 'X-Tool-Call-Id', 'X-Request-Id']
function response(key) {
  const meta = { success: { type: 'boolean', const: true }, requestId: text, traceId: text,
    ...(isPaged(key) ? { pagination: paginationSchema } : {}) }
  const schema = {
    type: 'object', required: ['data', 'meta'],
    properties: {
      data: responseSchemas[key],
      meta: { type: 'object', properties: meta, required: Object.keys(meta) },
    },
  }
  return { description: 'Authorized business result', content: { 'application/json': { schema } } }
}

const paths = {}
for (const op of operations) {
  const schema = inputSchema(op.fields)
  const parameters = [...requiredHeaders, ...(op.write ? ['Idempotency-Key'] : [])]
    .map(name => ({ in: 'header', name, required: true, schema: text }))
  const path = op.path.match(/[{](\w+)[}]/u)?.[1]
  if (path) parameters.push({ in: 'path', name: path, required: true, schema: text })
  const route = {
    operationId: op.operation, parameters, 'x-nomix-tool': op.tool, 'x-nomix-actions': op.actions,
    'x-nomix-optional': op.optional, responses: {
      '200': response(op.key), ...(op.write && { '202': response(op.key) }),
      '401': { description: 'Invalid service or user identity' }, '403': { description: 'Access denied' },
      default: { description: 'Request failed' },
    },
  }
  if (op.method === 'GET') {
    for (const [name, value] of Object.entries(schema.properties)) parameters.push({ in: 'query', name, schema: value })
  } else if (op.input) {
    route.requestBody = { required: true, content: { 'application/json': { schema } } }
  }
  const methods = paths[op.path] ??= {}
  assert.ok(!methods[op.method.toLowerCase()])
  methods[op.method.toLowerCase()] = route
}
const api = {
  openapi: '3.1.0', info: { title: 'Nomix Knowledge Gateway', version: '1.0.0' },
  security: [{ service: [] }], components: { securitySchemes: { service: { type: 'http', scheme: 'bearer' } } }, paths,
}
const file = new URL('../contracts/knowledge-gateway.openapi.json', import.meta.url)
if (process.argv.includes('--write')) writeFileSync(file, JSON.stringify(api, null, 2) + '\n')
else assert.deepEqual(JSON.parse(readFileSync(file)), api, 'Run npm run contracts:generate')
console.log('Verified ' + operations.length + ' Knowledge Gateway routes')
