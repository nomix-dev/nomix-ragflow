import { Context } from '@nomix-ai/nomix-harness/plugin'
import { onTestFinished } from 'vitest'
import BusinessIdentityRuntime from '../plugin/business-identity.js'
import KnowledgeRuntime, { type KnowledgeOperationContext, type KnowledgeOperations, type KnowledgeProvider } from '../plugin/service.js'
import type { Capability } from '../plugin/manifest.js'

const space = { spaceId: 's', name: 'space' }
const doc = { documentId: 'd', name: 'doc', knowledgeSpaceId: 's' }
const task = { operationId: 'o', status: 'PENDING' }
const accepted = { ...task, documentId: 'd' }
const chunk = { chunkId: 'b', documentId: 'd', content: 'text' }
export const pagination = { page: 1, pageSize: 20, totalItems: 1, totalPages: 1, hasNext: false }
export const resource: Record<string, string> = { knowledgeSpaceId: 's', documentId: 'd', citationId: 'c', operationId: 'o', chunkId: 'b' }
export const samples: Record<Capability, object> = {
  getSpace: space, createSpace: space, updateSpace: space, deleteSpace: { ...task, spaceId: 's' }, listSpaces: { items: [space] },
  getDocument: { documentId: 'd', spaceId: 's', name: 'doc' }, listDocuments: { items: [doc] },
  uploadDocument: accepted, replaceDocument: accepted, reindexDocument: accepted, deleteDocument: accepted,
  updateDocument: doc, enableDocument: doc, disableDocument: doc,
  getCitation: { citationId: 'c', documentId: 'd', matchedContent: 'text' },
  search: { hits: [{ citationId: 'c', documentId: 'd', content: 'text' }] },
  requestDownload: { documentId: 'd', fileName: 'doc.txt', downloadAvailable: true },
  getOperation: task, cancelOperation: task, retryOperation: { ...task, operationId: 'next', parentOperationId: 'o' },
  getStructure: { nodes: [{ nodeId: 'n', title: 'chapter' }] }, listChunks: { items: [chunk] }, getChunk: chunk,
  createChunk: chunk, updateChunk: chunk, deleteChunk: { chunkId: 'b' },
  parseDocument: { documentId: 'd', status: 'PENDING' }, stopDocument: { documentId: 'd', status: 'STOPPED' },
}

export function gatewayCall(provider: KnowledgeProvider, { identity, ...call }: KnowledgeOperationContext) {
  const context = new Context()
  onTestFinished(async () => { await context.fiber.dispose() })
  const identities = new BusinessIdentityRuntime(context)
  const knowledge = new KnowledgeRuntime(context)
  identities.bindSession(identity)
  knowledge.registerProvider(provider)
  return <K extends Capability>(key: K, ...args: Parameters<KnowledgeOperations[K]>) =>
    knowledge.execute({ ...call, sessionId: identity.sessionId }, key, ...args)
}
