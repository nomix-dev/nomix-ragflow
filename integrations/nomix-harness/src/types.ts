export type * from './session-types.js'
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
export type JsonObject = { [key: string]: JsonValue }
export interface RagFlowResult<T = JsonValue> { code: 0; data?: T; message?: string; total?: number }
export interface RequestOptions { signal?: AbortSignal }
export type NativeQuery = Record<string, string | number | boolean | readonly string[] | undefined>
type Pagination = { page?: number; page_size?: number; keywords?: string }
type NamedList = Pagination & { id?: string; ids?: string | readonly string[]; name?: string; type?: 'filter'; desc?: boolean }
export type DatasetListQuery = NamedList & {
  orderby?: 'create_time' | 'update_time'
  sort?: string
  include_parsing_status?: boolean
  owner_ids?: string | readonly string[]
  access_user_id?: string
  parser_id?: string
}
export type DocumentListQuery = NamedList & {
  orderby?: 'create_time' | 'update_time' | 'name'
  suffix?: string | readonly string[]
  types?: string | readonly string[]
  ingestion_status?: IngestionStatus | readonly IngestionStatus[]
  create_time_from?: number
  create_time_to?: number
  metadata?: string
  return_empty_metadata?: boolean
  [field: `metadata[${string}]`]: string | readonly string[]
}
export type ChunkListQuery = Pagination & {
  id?: string | readonly string[]
  chunk_ids?: string | readonly string[]
  chunk_id_prefix?: string
  available?: boolean | 0 | 1
}
export type TemplateGroupQuery = Pagination & {
  access_user_id?: string; scope?: string; orderby?: string; desc?: boolean; sort?: string
}
type ParserDetails = { parser_id?: string; pipeline_id?: string | null; pipeline_version_id?: string | null; parser_config?: JsonObject | null }
export type Dataset = JsonObject & ParserDetails & {
  id: string; name: string; embedding_model?: string; language?: string | null; permission?: string
  document_count?: number; chunk_count?: number; token_num?: number
}
export type IngestionStatus = 'UNSTART' | 'CREATED' | 'SCHEDULED' | 'RUNNING' | 'STOPPING' | 'COMPLETED' | 'STOPPED' | 'FAILED'
export type Document = JsonObject & ParserDetails & {
  id: string
  name: string
  ingestion_status: IngestionStatus
  progress?: number
  progress_msg?: string
  latest_ingestion_event?: JsonObject | null
  dataset_id?: string
  token_count?: number
  chunk_count?: number
  meta_fields?: JsonObject | null
}
export interface DocumentList { total: number; docs: Document[]; has_active_tasks: boolean }
export interface FilterResult { total: number; filter: JsonObject }
export type ListResult<Q, T> = Q extends { type: 'filter' } ? FilterResult
  : 'type' extends keyof Q ? T | FilterResult : T
export interface ParseResult { success_count: number }
export interface StopParseResult extends ParseResult { errors?: string[] }
export type DeleteSelection = string[] | { delete_all: true }
export type StopParseSelection = string[] | { cancel_all: true; run_statuses?: IngestionStatus[] }
export type DatasetDeleteResult = { success_count: number; errors: string[] } | { deleted: string[] }
export type Chunk = JsonObject & {
  id: string; document_id: string; dataset_id: string; content?: string
  important_keywords?: string[] | null; questions?: string[] | null; tag_kwd?: string[] | null
}
export type ChunkDetail = JsonObject & {
  doc_id: string; id?: string; content_with_weight?: string; content?: string; available_int?: number
}
export interface ChunkList {
  total: number
  chunks: Array<Chunk & { chunk_id: string; available: boolean }>
  doc: JsonObject & { id: string; dataset_id: string; ingestion_status: IngestionStatus }
}
export interface ChunkProcessing { status: 'processing' }
export interface PendingChunk extends ChunkProcessing { chunk: Chunk }
export interface CreateChunkRequest {
  content: string
  important_keywords?: string[]
  questions?: string[]
  image_base64?: string
  tag_kwd?: string[]
  tag_feas?: Record<string, number>
}
export type UpdateChunkRequest = Partial<CreateChunkRequest> & {
  available?: boolean
  positions?: JsonValue[]
} & ({ image_update_mode?: 'remove' } | { image_update_mode: 'append' | 'replace'; image_base64: string })
export interface StructureGraph {
  total_entities: number
  returned_entities: number
  templates: Array<{ template_id: string; template_name: string; kind: string; entities: JsonObject[]; relations: JsonObject[] }>
}
export interface UploadDocument { body: Blob; displayName: string }
export interface UploadOptions extends RequestOptions {
  parent_path?: string
  parser_config?: { table_column_mode?: string; table_column_roles?: Record<string, string> }
  return_raw_files?: boolean
}
export type RawUpload = JsonObject & ParserDetails & { id: string; name?: string; kb_id: string; ingestion_status: IngestionStatus; chunk_num: number; token_num: number }
export type UploadResult<O> = O extends { return_raw_files: true } ? RawUpload[] : O extends { return_raw_files: false } ? Document[]
  : 'return_raw_files' extends keyof O ? RawUpload[] | Document[] : Document[]
type BuiltinSelection = { parse_type: 1; parser_id: string; pipeline_id?: never; pipeline_version_id?: never }
type PipelineSelection = { parse_type: 2; pipeline_id: string; parser_id?: never; pipeline_version_id?: string }
export type ParserSelection = BuiltinSelection | RequiredVersion
type RequiredVersion = PipelineSelection & { pipeline_version_id: string }
type KeepSelection = {
  parse_type?: never; parser_id?: never; pipeline_id?: never; pipeline_version_id?: string
}
interface ParserSettings {
  parser_config?: Record<`${string}:${string}`, JsonObject>
}
interface DatasetSettings extends ParserSettings {
  language?: string
  embedding_model?: string
  permission?: 'me' | 'team'
}
export type CreateDatasetRequest = DatasetSettings & ParserSelection & { name: string }
export type UpdateDatasetRequest = DatasetSettings & (BuiltinSelection | PipelineSelection | KeepSelection) & {
  name?: string
  description?: string
  avatar?: string
  pagerank?: number
  connectors?: Array<{ id: string; auto_parse?: string }>
}
export type UpdateDocumentRequest = ParserSettings & (KeepSelection | BuiltinSelection | PipelineSelection) & {
  enabled?: 0 | 1
  name?: string
  meta_fields?: Record<string, string | number | (string | number)[]>
}
export interface MetadataField {
  key: string
  type: 'string' | 'list' | 'time' | 'number'
  description?: string | null
  enum?: string[] | null
}
export interface MetadataConfig {
  enabled: boolean
  metadata: MetadataField[]
  built_in_metadata: MetadataField[]
}
type MetadataRule = { name: string; comparison_operator: string; value?: JsonValue }
export interface RetrieveRequest {
  dataset_ids: string[]
  question: string
  document_ids?: string[]
  page?: number
  page_size?: number
  similarity_threshold?: number
  vector_similarity_weight?: number
  keywords_similarity_weight?: number
  knn_top_k?: number
  knn_num_candidates?: number
  rerank_candidates_count?: number
  rerank_id?: string
  keyword?: boolean
  cross_languages?: string[]
  search_id?: string
  meta_data_filter?: JsonObject
  metadata_condition?: { logic?: 'and' | 'or'; conditions: MetadataRule[] }
  include_knowledge_compilation?: boolean
  knowledge_compilation_scope?: 'document' | 'dataset' | 'all'
  highlight?: boolean
}
export interface RetrievalResult { total: number; chunks: JsonObject[]; doc_aggs: JsonObject[] | null; labels?: Record<string, number> | null }
type GroupTemplate = { id?: string; name: string; description?: string; kind: string; config?: JsonObject }
export interface CreateTemplateGroupRequest {
  name: string
  description?: string
  templates: readonly [GroupTemplate, ...GroupTemplate[]]
}
export type UpdateTemplateGroupRequest = Partial<CreateTemplateGroupRequest>
export interface TemplateGroup {
  id: string; name: string; description: string; scope: string; create_time?: string; update_time?: string
  templates: Array<{ id: string; name: string; description: string; kind: string; config: JsonObject; create_time?: string; update_time?: string }>
}
export interface TemplateGroupList { groups: TemplateGroup[]; total: number }
