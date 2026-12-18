import { validateJsonSchemaValue, type JsonSchemaNode } from '@nomix-ai/nomix-harness/plugin/tools'
import { isPaged, paginationSchema, responseSchemas } from './knowledge-contract.js'
import type { Operation } from './manifest.js'

function invalid() {
  return Object.assign(new TypeError('Invalid knowledge result'), { status: 502 })
}

// Copy only public JSON data. Open metadata still needs credential checks on keys and values.
function project(schema: JsonSchemaNode | undefined, value: unknown, secrets: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map(item => project(schema?.items, item, secrets))
  if (value && typeof value === 'object') {
    const properties = schema?.properties
    const row = value as Record<string, unknown>
    const keys = properties ? Object.keys(properties).filter(key => Object.hasOwn(row, key)) : Object.keys(row)
    return Object.fromEntries(keys.map(key => {
      for (const secret of secrets) if (key.includes(secret)) throw invalid()
      return [key, project(properties?.[key], row[key], secrets)]
    }))
  }
  if (typeof value === 'string') {
    for (const secret of secrets) if (value.includes(secret)) throw invalid()
  } else if (value !== null && typeof value !== 'boolean' && !Number.isFinite(value)) throw invalid()
  return value
}

function matchesResource(op: Operation, resource: unknown, data: Record<string, unknown>) {
  if (!op.pathKey) return true
  if (op.key === 'listDocuments') {
    return Array.isArray(data.items) && data.items.every(item => item.knowledgeSpaceId === resource)
  }
  if (op.key === 'retryOperation') {
    return data.parentOperationId === resource && !!data.operationId && data.operationId !== resource
  }
  if (op.key === 'listChunks' && Array.isArray(data.items)
    && data.items.some(item => Object.hasOwn(item, 'documentId') && item.documentId !== resource)) return false
  const field = op.pathKey === 'knowledgeSpaceId' ? 'spaceId' : op.pathKey
  return !Object.hasOwn(data, field) || data[field] === resource
}

export function publicResult(op: Operation, data: unknown, resource: unknown, secrets: ReadonlySet<string>) {
  const schema = responseSchemas[op.key]
  if (validateJsonSchemaValue(schema, data).length) throw invalid()
  const result = project(schema, data, secrets) as Record<string, unknown>
  if (isPaged(op.key)) {
    const { pagination } = data as Record<string, unknown>
    if (validateJsonSchemaValue(paginationSchema, pagination).length) throw invalid()
    result.pagination = project(paginationSchema, pagination, secrets)
  }
  if (!matchesResource(op, resource, result)) throw invalid()
  return result
}
