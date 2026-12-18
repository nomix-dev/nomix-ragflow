import { NativeTransport, resourceId as id, resourceIds as ids } from './native-transport.js'
import type { RagFlowBusinessClientOptions } from './native-transport.js'
import { sessionResources } from './session-client.js'
import type {
  DatasetListQuery, DocumentListQuery, ChunkListQuery, TemplateGroupQuery, TemplateGroupList,
  TemplateGroup, CreateTemplateGroupRequest, UpdateTemplateGroupRequest, UploadOptions, UploadResult, DeleteSelection, StopParseSelection, DatasetDeleteResult,
  MetadataConfig, ChunkList, ChunkDetail, CreateChunkRequest, CreateDatasetRequest, Dataset, Document, DocumentList,
  ListResult, ParseResult, StopParseResult, RequestOptions, RetrievalResult, RetrieveRequest,
  StructureGraph, UpdateDatasetRequest, UpdateDocumentRequest, UploadDocument, PendingChunk, ChunkProcessing, UpdateChunkRequest,
} from './types.js'

export type { RagFlowBusinessClientOptions } from './native-transport.js'

const dataset = (value: string) => `datasets/${id(value)}`
const documents = (value: string) => `${dataset(value)}/documents`
const document = (space: string, value: string) => `${documents(space)}/${id(value)}`
const chunks = (space: string, value: string) => `${document(space, value)}/chunks`

function deletion(selection: DeleteSelection, key: 'ids' | 'chunk_ids') {
  if (Array.isArray(selection)) return { [key]: ids(selection), delete_all: false }
  if (selection?.delete_all !== true || 'ids' in selection || 'chunk_ids' in selection) throw new TypeError('Expected IDs or explicit delete_all')
  return { delete_all: true }
}

/** Server-side native API SDK. Keep credentials on the host. */
export class RagFlowBusinessClient {
  private readonly http: NativeTransport
  readonly chats
  readonly agents
  readonly sessions
  readonly memories
  readonly memoryMessages

  constructor(options: RagFlowBusinessClientOptions) {
    this.http = new NativeTransport(options)
    const resources = sessionResources(this.http)
    this.chats = resources.chats
    this.agents = resources.agents
    this.sessions = resources.sessions
    this.memories = resources.memories
    this.memoryMessages = resources.memoryMessages
  }

  readonly datasets = {
    list: <const Q extends DatasetListQuery = Record<never, never>>(query?: Q, options?: RequestOptions) => this.http.json<ListResult<Q, Dataset[]>>('GET', 'datasets', undefined, query, options),
    get: (value: string, options?: RequestOptions) => this.http.json<Dataset>('GET', dataset(value), undefined, undefined, options),
    create: (body: CreateDatasetRequest, options?: RequestOptions) => this.http.json<Dataset>('POST', 'datasets', body, undefined, options),
    update: (value: string, body: UpdateDatasetRequest, options?: RequestOptions) => this.http.json<Dataset>('PUT', dataset(value), body, undefined, options),
    getMetadataConfig: (value: string, options?: RequestOptions) => this.http.json<MetadataConfig>('GET', `${dataset(value)}/metadata/config`, undefined, undefined, options),
    updateMetadataConfig: (value: string, body: Partial<MetadataConfig>, options?: RequestOptions) => this.http.json<MetadataConfig>('PUT', `${dataset(value)}/metadata/config`, body, undefined, options),
    delete: (selection: DeleteSelection, options?: RequestOptions) => this.http.json<DatasetDeleteResult>('DELETE', 'datasets', deletion(selection, 'ids'), undefined, options),
  }

  readonly documents = {
    list: <const Q extends DocumentListQuery = Record<never, never>>(space: string, query?: Q, options?: RequestOptions) => this.http.json<ListResult<Q, DocumentList>>('GET', documents(space), undefined, query, options),
    /** Native metadata lookup returns {total, docs}; GET on the item URL downloads a file. */
    get: (space: string, value: string, options?: RequestOptions) => { id(value); return this.documents.list(space, { id: value }, options) },
    upload: <const O extends UploadOptions = Record<never, never>>(space: string, files: UploadDocument[], options?: O) => {
      if (!Array.isArray(files) || !files.length) throw new TypeError('At least one file is required')
      const form = new FormData()
      for (const file of files) {
        if (!(file.body instanceof Blob) || typeof file.displayName !== 'string' || !file.displayName.trim() || /[\p{Cc}/\\]/u.test(file.displayName)) throw new TypeError('A Blob and filename are required')
        form.append('file', file.body, file.displayName)
      }
      if (options?.parent_path !== undefined) form.append('parent_path', options.parent_path)
      if (options?.parser_config !== undefined) form.append('parser_config', JSON.stringify(options.parser_config))
      return this.http.json<UploadResult<O>>('POST', documents(space), form, { return_raw_files: options?.return_raw_files }, options)
    },
    createEmpty: (space: string, body: { name: string }, options?: RequestOptions) =>
      this.http.json<Document>('POST', documents(space), body, { type: 'empty' }, options),
    uploadWeb: (space: string, body: { name: string; url: string }, options?: RequestOptions) => {
      const form = new FormData()
      form.append('name', body.name)
      form.append('url', body.url)
      return this.http.json<Document>('POST', documents(space), form, { type: 'web' }, options)
    },
    download: (space: string, value: string, options?: RequestOptions) => this.http.download(document(space, value), options),
    update: (space: string, value: string, body: UpdateDocumentRequest, options?: RequestOptions) => this.http.json<Document>('PATCH', document(space, value), body, undefined, options),
    delete: (space: string, selection: DeleteSelection, options?: RequestOptions) => this.http.json<{ deleted: number }>('DELETE', documents(space), deletion(selection, 'ids'), undefined, options),
    /** Starts asynchronous native parsing, which can remove existing parsing/index artifacts. */
    startParse: (space: string, document_ids: string[], options?: RequestOptions) =>
      this.http.json<ParseResult>('POST', documents(space) + '/parse', { document_ids }, undefined, options),
    stopParse: (space: string, selection: StopParseSelection, options?: RequestOptions) =>
      this.http.json<StopParseResult>('POST', documents(space) + '/stop', Array.isArray(selection) ? { document_ids: selection } : selection, undefined, options),
  }

  readonly chunks = {
    list: (space: string, doc: string, query?: ChunkListQuery, options?: RequestOptions) => this.http.json<ChunkList>('GET', chunks(space, doc), undefined, query, options),
    get: (space: string, doc: string, chunk: string, options?: RequestOptions) => this.http.json<ChunkDetail>('GET', `${chunks(space, doc)}/${id(chunk)}`, undefined, undefined, options),
    create: (space: string, doc: string, body: CreateChunkRequest, options?: RequestOptions) => this.http.json<PendingChunk>('POST', chunks(space, doc), body, undefined, options),
    update: (space: string, doc: string, chunk: string, body: UpdateChunkRequest, options?: RequestOptions) => this.http.json<ChunkProcessing>('PATCH', `${chunks(space, doc)}/${id(chunk)}`, body, undefined, options),
    delete: (space: string, doc: string, selection: DeleteSelection, options?: RequestOptions) => this.http.json<{ deleted_count: number }>('DELETE', chunks(space, doc), deletion(selection, 'chunk_ids'), undefined, options),
  }

  readonly retrieval = {
    search: (body: RetrieveRequest, options?: RequestOptions) =>
      this.http.json<RetrievalResult>('POST', 'retrieval', body, undefined, options),
  }
  readonly pageIndex = {
    getStructure: (space: string, doc: string, options?: RequestOptions & { keywords?: string }) => this.http.json<StructureGraph>('GET', `${document(space, doc)}/structure/graph`, undefined, { keywords: options?.keywords }, options),
  }

  readonly templateGroups = {
    list: (query?: TemplateGroupQuery, options?: RequestOptions) => this.http.json<TemplateGroupList>('GET', 'compilation-template-groups', undefined, query, options),
    get: (value: string, options?: RequestOptions) => this.http.json<TemplateGroup>('GET', `compilation-template-groups/${id(value)}`, undefined, undefined, options),
    create: (body: CreateTemplateGroupRequest, options?: RequestOptions) => this.http.json<TemplateGroup>('POST', 'compilation-template-groups', body, undefined, options),
    update: (value: string, body: UpdateTemplateGroupRequest, options?: RequestOptions) => this.http.json<TemplateGroup>('PUT', `compilation-template-groups/${id(value)}`, body, undefined, options),
    delete: (value: string, options?: RequestOptions) => this.http.json<void>('DELETE', `compilation-template-groups/${id(value)}`, undefined, undefined, options),
  }
}
