import { operations, type Capability, type Operation } from './manifest.js'
import type { JsonObject } from '../src/types.js'

export const knowledgeGatewayRoutes = Object.fromEntries(operations.map(op => [op.operation, op])) as Record<Operation['operation'], Operation>

export function inputSchema(parameters: Operation['parameters']) {
  const properties = Object.fromEntries(Object.entries(parameters).map(([name, field]) => {
    const { required: _, ...schema } = { required: false, ...field }
    return [name, schema]
  }))
  const required = Object.entries(parameters).filter(([, field]) => 'required' in field).map(([name]) => name)
  return { type: 'object' as const, properties, required, additionalProperties: false }
}
export const knowledgeGatewaySchemas = Object.fromEntries(operations.map(op => [op.toolSchema, inputSchema(op.parameters)]))

const text = { type: 'string' } as const
const integer = { type: 'integer' } as const
const object = { type: 'object' } as const
const list = <T>(items: T) => ({ type: 'array' as const, items })
function record<R extends object, O extends object = {}>(required: R, optional?: O) {
  return { type: 'object' as const, properties: { ...required, ...optional }, required: Object.keys(required) as (keyof R & string)[] }
}

export const paginationSchema = record({ page: integer, pageSize: integer, totalItems: integer, totalPages: integer, hasNext: { type: 'boolean' as const } })
const space = record({ spaceId: text, name: text }, { code: text, description: text, status: text, version: integer })
const document = record({ documentId: text, name: text, knowledgeSpaceId: text }, { status: text, version: integer, metadata: object })
const detail = record({ documentId: text, name: text, spaceId: text }, { status: text, version: integer, metadata: object })
const task = { operationId: text, status: text }
const operation = record(task, { resourceId: text })
const accepted = record({ ...task, documentId: text }, { resourceId: text })
const hit = record({ documentId: text, citationId: text, content: text },
  { documentName: text, spaceId: text, score: { type: 'number' as const }, metadata: object })

const node = record({ nodeId: text, title: text }, { parentId: text, content: text })
const chunk = record({ chunkId: text, content: text }, { documentId: text, available: { type: 'boolean' as const } })
const parseStatus = record({ documentId: text, status: text }, { operationId: text })

/** Public fields returned to the caller, including nested items. */
export const responseSchemas = {
  listSpaces: record({ items: list(space) }), getSpace: space, createSpace: space, updateSpace: space,
  deleteSpace: record({ ...task, spaceId: text }, { resourceId: text }),
  listDocuments: record({ items: list(document) }), getDocument: detail,
  uploadDocument: accepted, replaceDocument: accepted, reindexDocument: accepted, deleteDocument: accepted,
  updateDocument: document, enableDocument: document, disableDocument: document,
  getCitation: record({ documentId: text, citationId: text, matchedContent: text }, { beforeContent: text, afterContent: text }),
  requestDownload: record({ documentId: text, fileName: text, downloadAvailable: { type: 'boolean' as const, const: true as const } }),
  search: record({ hits: list(hit) }, { query: text, traceId: text }),
  getOperation: operation, cancelOperation: operation, retryOperation: record({ ...task, parentOperationId: text }, { resourceId: text }),
  getStructure: record({ nodes: list(node) }, { documentId: text }),
  listChunks: record({ items: list(chunk) }, { documentId: text, total: integer }),
  getChunk: chunk, createChunk: chunk, updateChunk: chunk, deleteChunk: record({ chunkId: text }),
  parseDocument: parseStatus, stopDocument: parseStatus,
} satisfies Record<Capability, object>

export function isPaged(key: Capability) {
  return key === 'listSpaces' || key === 'listDocuments'
}

type Fields<P, R extends keyof P> = { [K in R]: Value<P[K]> } & { [K in Exclude<keyof P, R>]?: Value<P[K]> }
type Value<S> = S extends { const: infer C } ? C
  : S extends { type: 'string' } ? string
  : S extends { type: 'boolean' } ? boolean
  : S extends { type: 'integer' | 'number' } ? number
  : S extends { items: infer T } ? Value<T>[]
  : S extends { properties: infer P; required: (infer R)[] } ? Fields<P, R & keyof P>
  : JsonObject

type Request<K extends Capability, P = Extract<Operation, { key: K }>['fields']> =
  Fields<P, { [F in keyof P]: P[F] extends { required: true } ? F : never }[keyof P]>
type Result<K extends Capability> = Value<typeof responseSchemas[K]>

export type PaginationMeta = Value<typeof paginationSchema>
export type ListSpacesRequest = Request<'listSpaces'>
export type ListDocumentsRequest = Request<'listDocuments'>
export type CitationContextRequest = Request<'getCitation'>
export type RetrievalRequest = Request<'search'>
export type KnowledgeSpaceCreateRequest = Request<'createSpace'>
export type KnowledgeSpaceUpdateRequest = Request<'updateSpace'>
export type KnowledgeDocumentUploadRequest = Request<'uploadDocument'>
export type KnowledgeDocumentUpdateRequest = Request<'updateDocument'>
export type VersionedResourceRequest = Request<'enableDocument'>
export type KnowledgeDocumentReplaceRequest = Request<'replaceDocument'>
export type DeleteResourceRequest = Request<'deleteSpace'>
export type DocumentDeleteRequest = Request<'deleteDocument'>
export type OperationReasonRequest = Request<'cancelOperation'>
export type KnowledgeSpace = Result<'getSpace'>
export type KnowledgeSpacePage = Result<'listSpaces'> & { pagination: PaginationMeta }
export type KnowledgeDocument = Result<'updateDocument'>
export type KnowledgeDocumentDetail = Result<'getDocument'>
export type KnowledgeDocumentPage = Result<'listDocuments'> & { pagination: PaginationMeta }
export type RetrievalHit = Value<typeof hit>
export type RetrievalResult = Result<'search'>
export type CitationSource = Result<'getCitation'>
export type DownloadAvailability = Result<'requestDownload'>
export type KnowledgeOperation = Result<'getOperation'>
export type ManualRetryOperation = Result<'retryOperation'>
export type DocumentOperationAccepted = Result<'uploadDocument'>
export type SpaceOperationAccepted = Result<'deleteSpace'>
export type KnowledgeStructure = Result<'getStructure'>
export type KnowledgeChunkList = Result<'listChunks'>
export type KnowledgeChunk = Result<'getChunk'>
export type ChunkDeletion = Result<'deleteChunk'>
export type DocumentParseStatus = Result<'parseDocument'>
