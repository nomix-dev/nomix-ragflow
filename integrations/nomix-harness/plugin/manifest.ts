const string = { type: 'string' } as const
const requiredString = { ...string, required: true } as const
const integer = { type: 'integer' } as const
const object = { type: 'object', additionalProperties: true } as const
const strings = { type: 'array', items: string } as const
type Field = typeof string | typeof requiredString | typeof integer | typeof object | typeof strings

function route<K extends string, O extends string, const F extends Record<string, Field>>(key: K, operation: O, method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  suffix: string, name: string, risk: 'read' | 'write' | 'admin', actions: string, approval: 'allow' | 'ask',
  fields: F, optional = false) {
  const param = suffix.match(/[{](\w+)[}]/u)?.[1]
  const pathKey = param === 'spaceId' ? 'knowledgeSpaceId' : param
  const parameters: Record<string, Field> = { ...fields }
  if (pathKey) parameters[pathKey] = requiredString
  return {
    key, operation, method, path: '/internal/v1/knowledge' + suffix, pathKey, risk, optional, fields,
    tool: 'knowledge_' + name, toolSchema: operation + 'ToolInput', actions: actions.split(' '), approval,
    input: Object.keys(fields).length > 0, write: risk !== 'read', parameters,
  }
}

export const operations = [
  route('getCitation', 'knowledgeCitationRead', 'GET', '/citations/{citationId}', 'source_read', 'read', 'DOCUMENT_VIEW', 'allow', { contextBefore: integer, contextAfter: integer }),
  route('requestDownload', 'knowledgeDocumentRequestDownload', 'POST', '/documents/{documentId}:request-download', 'document_download', 'read', 'DOCUMENT_DOWNLOAD', 'ask', {}, true),
  route('deleteDocument', 'knowledgeDocumentDelete', 'POST', '/documents/{documentId}:delete', 'document_delete', 'admin', 'DOCUMENT_DELETE', 'ask', { expectedVersion: integer, reason: string }),
  route('disableDocument', 'knowledgeDocumentDisable', 'POST', '/documents/{documentId}:disable', 'document_disable', 'write', 'DOCUMENT_UPDATE', 'ask', { expectedVersion: integer, reason: string }, true),
  route('enableDocument', 'knowledgeDocumentEnable', 'POST', '/documents/{documentId}:enable', 'document_enable', 'write', 'DOCUMENT_UPDATE', 'ask', { expectedVersion: integer, reason: string }, true),
  route('getDocument', 'knowledgeDocumentGet', 'GET', '/documents/{documentId}', 'document_get', 'read', 'DOCUMENT_VIEW', 'allow', {}),
  route('reindexDocument', 'knowledgeDocumentReindex', 'POST', '/documents/{documentId}:reindex', 'document_reindex', 'write', 'DOCUMENT_REINDEX', 'ask', { expectedVersion: integer, reason: string }, true),
  route('replaceDocument', 'knowledgeDocumentReplace', 'POST', '/documents/{documentId}:replace', 'document_replace', 'write', 'DOCUMENT_UPDATE', 'ask', { fileResourceId: requiredString, expectedVersion: integer, reason: string }, true),
  route('listDocuments', 'knowledgeDocumentsList', 'GET', '/spaces/{spaceId}/documents', 'document_list', 'read', 'DOCUMENT_VIEW', 'allow', { page: integer, pageSize: integer }),
  route('updateDocument', 'knowledgeDocumentUpdate', 'PATCH', '/documents/{documentId}', 'document_update', 'write', 'DOCUMENT_UPDATE', 'allow', { name: string, metadata: object, expectedVersion: integer }),
  route('uploadDocument', 'knowledgeDocumentUpload', 'POST', '/spaces/{spaceId}/documents', 'document_upload', 'write', 'DOCUMENT_UPLOAD', 'allow', { fileResourceId: requiredString, documentName: string, metadata: object }, true),
  route('cancelOperation', 'knowledgeOperationCancel', 'POST', '/operations/{operationId}:cancel', 'operation_cancel', 'write', 'ORIGINAL_OPERATION_PERMISSION', 'ask', { reason: string }, true),
  route('getOperation', 'knowledgeOperationGet', 'GET', '/operations/{operationId}', 'operation_get', 'read', 'RESOURCE_VIEW', 'allow', {}, true),
  route('retryOperation', 'knowledgeOperationRetry', 'POST', '/operations/{operationId}:retry', 'operation_retry', 'write', 'ORIGINAL_OPERATION_PERMISSION OPERATION_RETRY', 'ask', { reason: string }, true),
  route('search', 'knowledgeSearch', 'POST', '/search', 'search', 'read', 'KNOWLEDGE_SEARCH', 'allow', { query: requiredString, knowledgeSpaceIds: strings, documentIds: strings, limit: integer, metadataFilter: object }),
  route('createSpace', 'knowledgeSpaceCreate', 'POST', '/spaces', 'space_create', 'admin', 'SPACE_CREATE', 'ask', { name: requiredString, description: string, code: string }),
  route('deleteSpace', 'knowledgeSpaceDelete', 'POST', '/spaces/{spaceId}:delete', 'space_delete', 'admin', 'SPACE_DELETE', 'ask', { expectedVersion: integer, reason: string }),
  route('getSpace', 'knowledgeSpaceGet', 'GET', '/spaces/{spaceId}', 'space_get', 'read', 'SPACE_VIEW', 'allow', {}),
  route('listSpaces', 'knowledgeSpacesList', 'GET', '/spaces', 'space_list', 'read', 'SPACE_VIEW', 'allow', { page: integer, pageSize: integer }),
  route('updateSpace', 'knowledgeSpaceUpdate', 'PATCH', '/spaces/{spaceId}', 'space_update', 'admin', 'SPACE_UPDATE', 'ask', { name: string, description: string, expectedVersion: integer }),
  route('getStructure', 'knowledgeGetStructure', 'GET', '/documents/{documentId}/structure', 'structure_get', 'read', 'STRUCTURE_GET', 'allow', { keywords: string }, true),
  route('listChunks', 'knowledgeListChunks', 'GET', '/documents/{documentId}/chunks', 'chunk_list', 'read', 'CHUNK_LIST', 'allow', { page: integer, pageSize: integer, keywords: string }, true),
  route('getChunk', 'knowledgeGetChunk', 'GET', '/chunks/{chunkId}', 'chunk_get', 'read', 'CHUNK_GET', 'allow', {}, true),
  route('createChunk', 'knowledgeCreateChunk', 'POST', '/documents/{documentId}/chunks', 'chunk_create', 'write', 'CHUNK_CREATE', 'ask', { content: requiredString }, true),
  route('updateChunk', 'knowledgeUpdateChunk', 'PATCH', '/chunks/{chunkId}', 'chunk_update', 'write', 'CHUNK_UPDATE', 'ask', { content: requiredString }, true),
  route('deleteChunk', 'knowledgeDeleteChunk', 'DELETE', '/chunks/{chunkId}', 'chunk_delete', 'admin', 'CHUNK_DELETE', 'ask', {}, true),
  route('parseDocument', 'knowledgeParseDocument', 'POST', '/documents/{documentId}:parse', 'document_parse', 'write', 'DOCUMENT_PARSE', 'ask', {}, true),
  route('stopDocument', 'knowledgeStopDocument', 'POST', '/documents/{documentId}:stop', 'document_stop', 'write', 'DOCUMENT_STOP', 'ask', {}, true),
]
export type Operation = typeof operations[number]
export type Capability = Operation['key']
export const knowledgeGatewayCapabilityManifest = { operations }
