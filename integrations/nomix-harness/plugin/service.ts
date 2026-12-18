import { Service, type Context } from '@nomix-ai/nomix-harness/plugin'
import type { ResolvedBusinessIdentity } from './business-identity.js'
import type { CredentialProvider } from '@nomix-ai/nomix-harness/plugin/credentials'
import { operations, type Capability } from './manifest.js'
import { publicResult } from './result.js'
import type {
  KnowledgeStructure,
  KnowledgeChunkList,
  KnowledgeChunk,
  ChunkDeletion,
  DocumentParseStatus,
  CitationContextRequest,
  CitationSource,
  DeleteResourceRequest,
  DocumentOperationAccepted,
  DocumentDeleteRequest,
  DownloadAvailability,
  KnowledgeDocument,
  KnowledgeDocumentDetail,
  KnowledgeDocumentPage,
  KnowledgeDocumentReplaceRequest,
  KnowledgeDocumentUpdateRequest,
  KnowledgeDocumentUploadRequest,
  KnowledgeOperation,
  KnowledgeSpace,
  ManualRetryOperation,
  KnowledgeSpaceCreateRequest,
  KnowledgeSpacePage,
  KnowledgeSpaceUpdateRequest,
  ListDocumentsRequest,
  ListSpacesRequest,
  OperationReasonRequest,
  RetrievalRequest,
  RetrievalResult,
  SpaceOperationAccepted,
  VersionedResourceRequest,
} from './knowledge-contract.js'
export interface ReadOptions { signal?: AbortSignal }
export interface WriteOptions extends ReadOptions { idempotencyKey: string }

declare module '@nomix-ai/nomix-harness/plugin' { interface Context { knowledge: KnowledgeRuntime } }

export interface KnowledgeOperationContext {
  readonly credentials: Pick<CredentialProvider, 'resolve'>
  readonly identity: ResolvedBusinessIdentity
  readonly signal: AbortSignal
  readonly toolCallId: string
  readonly requestId: string
}

/** Provider-neutral business API consumed by Agent tools. */
export interface KnowledgeOperations {
  search(input: RetrievalRequest, options?: ReadOptions): Promise<RetrievalResult>
  listSpaces(input: ListSpacesRequest, options?: ReadOptions): Promise<KnowledgeSpacePage>
  getSpace(knowledgeSpaceId: string, options?: ReadOptions): Promise<KnowledgeSpace>
  createSpace(input: KnowledgeSpaceCreateRequest, options: WriteOptions): Promise<KnowledgeSpace>
  updateSpace(knowledgeSpaceId: string, input: KnowledgeSpaceUpdateRequest, options: WriteOptions): Promise<KnowledgeSpace>
  deleteSpace(knowledgeSpaceId: string, input: DeleteResourceRequest, options: WriteOptions): Promise<SpaceOperationAccepted>
  listDocuments(knowledgeSpaceId: string, input: ListDocumentsRequest, options?: ReadOptions): Promise<KnowledgeDocumentPage>
  getDocument(documentId: string, options?: ReadOptions): Promise<KnowledgeDocumentDetail>
  uploadDocument(knowledgeSpaceId: string, input: KnowledgeDocumentUploadRequest, options: WriteOptions): Promise<DocumentOperationAccepted>
  updateDocument(documentId: string, input: KnowledgeDocumentUpdateRequest, options: WriteOptions): Promise<KnowledgeDocument>
  replaceDocument(documentId: string, input: KnowledgeDocumentReplaceRequest, options: WriteOptions): Promise<DocumentOperationAccepted>
  enableDocument(documentId: string, input: VersionedResourceRequest, options: WriteOptions): Promise<KnowledgeDocument>
  disableDocument(documentId: string, input: VersionedResourceRequest, options: WriteOptions): Promise<KnowledgeDocument>
  reindexDocument(documentId: string, input: VersionedResourceRequest, options: WriteOptions): Promise<DocumentOperationAccepted>
  deleteDocument(documentId: string, input: DocumentDeleteRequest, options: WriteOptions): Promise<DocumentOperationAccepted>
  requestDownload(documentId: string, options?: ReadOptions): Promise<DownloadAvailability>
  getCitation(citationId: string, input: CitationContextRequest, options?: ReadOptions): Promise<CitationSource>
  getOperation(operationId: string, options?: ReadOptions): Promise<KnowledgeOperation>
  cancelOperation(operationId: string, input: OperationReasonRequest, options: WriteOptions): Promise<KnowledgeOperation>
  getStructure(documentId: string, input: { keywords?: string }, options?: ReadOptions): Promise<KnowledgeStructure>
  listChunks(documentId: string, input: ListDocumentsRequest & { keywords?: string }, options?: ReadOptions): Promise<KnowledgeChunkList>
  getChunk(chunkId: string, options?: ReadOptions): Promise<KnowledgeChunk>
  createChunk(documentId: string, input: { content: string }, options: WriteOptions): Promise<KnowledgeChunk>
  updateChunk(chunkId: string, input: { content: string }, options: WriteOptions): Promise<KnowledgeChunk>
  deleteChunk(chunkId: string, options: WriteOptions): Promise<ChunkDeletion>
  parseDocument(documentId: string, options: WriteOptions): Promise<DocumentParseStatus>
  stopDocument(documentId: string, options: WriteOptions): Promise<DocumentParseStatus>
  retryOperation(operationId: string, input: OperationReasonRequest, options: WriteOptions): Promise<ManualRetryOperation>
}

export type KnowledgeHandlers = {
  [K in Capability]?: (operation: KnowledgeOperationContext, ...args: Parameters<KnowledgeOperations[K]>) => ReturnType<KnowledgeOperations[K]>
}

export interface KnowledgeProvider {
  readonly id: string
  readonly handlers: KnowledgeHandlers
}

type ToolCall = Omit<KnowledgeOperationContext, 'identity'> & { sessionId: string }

export class KnowledgeRuntime extends Service {
  private provider?: KnowledgeProvider
  private readonly listeners = new Set<() => void>()

  constructor(ctx: Context) { super(ctx, 'knowledge') }

  onChange(listener: () => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private refresh() {
    const failures: unknown[] = []
    for (const update of this.listeners) {
      try { update() } catch (error) { failures.push(error) }
    }
    if (failures.length) throw new AggregateError(failures, 'Failed to refresh knowledge tools')
  }

  registerProvider(provider: KnowledgeProvider): () => void {
    if (this.provider) throw new Error('A knowledge provider is already registered')
    if (Object.entries(provider.handlers).some(([key, fn]) => typeof fn !== 'function' || !operations.some(op => op.key === key))) {
      throw new TypeError('Declare supported knowledge operations')
    }
    const release = this.ctx.effect(() => {
      const remove = () => {
        this.provider = undefined
        this.refresh()
      }
      this.provider = provider
      try { this.refresh() } catch (error) {
        remove()
        throw error
      }
      return remove
    }, 'knowledge.registerProvider')
    return () => void release()
  }

  supports(key: Capability) {
    return !!this.provider && Object.hasOwn(this.provider.handlers, key)
  }

  async execute<K extends Capability>({ sessionId, credentials, ...call }: ToolCall, key: K,
    ...args: Parameters<KnowledgeOperations[K]>): Promise<Awaited<ReturnType<KnowledgeOperations[K]>>> {
    const op = operations.find(entry => entry.key === key)
    const handler = this.provider?.handlers[key]
    if (!op || !handler || !this.supports(key)) throw new Error('Knowledge provider unavailable')
    call.signal.throwIfAborted()
    const identity = this.ctx.get('businessIdentity', true)?.resolveUserAssertion(sessionId)
    if (!identity || identity.sessionId !== sessionId) throw new Error('Missing business identity')
    const secrets = new Set([identity.userAssertion])
    const operation: KnowledgeOperationContext = {
      ...call, identity,
      credentials: {
        async resolve(ref) {
          const credential = await credentials.resolve(ref)
          const token = credential?.value.trim()
          if (token) secrets.add(token)
          return credential
        },
      },
    }
    const result = await handler(operation, ...args)
    call.signal.throwIfAborted()
    return publicResult(op, result, args[0], secrets) as Awaited<ReturnType<KnowledgeOperations[K]>>
  }
}

export default KnowledgeRuntime
