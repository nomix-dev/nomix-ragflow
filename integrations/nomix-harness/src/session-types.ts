import type { JsonObject, JsonValue, RagFlowResult, RequestOptions } from './types.js'

export interface SessionTarget { kind: 'chat' | 'agent'; ownerId: string }
export interface SessionDetailOptions extends RequestOptions {
  include_reference?: boolean
  include_prompt?: boolean
  include_dsl?: boolean
}

type Page = { page?: number; page_size?: number }
type Multiple = string | readonly string[]
type ChatOrder = { orderby?: 'create_time' | 'update_time' | 'name'; desc?: boolean; sort?: Multiple }
export type ChatListQuery = Page & ChatOrder & {
  id?: string
  name?: string
  keywords?: string
  owner_ids?: Multiple
}
export type AgentListQuery = Page & ({ type: 'filter'; canvas_category?: string } | {
  type?: never
  keywords?: string
  canvas_category?: Multiple
  canvas_type?: string
  orderby?: string
  desc?: boolean
  sort?: Multiple
  owner_ids?: Multiple
  tags?: Multiple
})
export type SessionListQuery<K> = Page & {
  id?: string
  user_id?: string
  include_history?: boolean
  include_prompt?: boolean
  include_reference?: boolean
} & (K extends 'agent' ? {
  keywords?: string
  from_date?: string
  to_date?: string
  orderby?: string
  desc?: boolean
  dsl?: boolean
} : ChatOrder & { name?: string })
export type MemoryListQuery = Page & {
  ids?: never
  type?: 'filter'
  keywords?: string
  storage_type?: string
  memory_type?: Multiple
  owner_ids?: Multiple
  access_user_id?: string
}

export type CreateChatRequest = {
  name: string
  description?: string
  icon?: string
  language?: string
  llm_id?: string
  tenant_llm_id?: string
  llm_setting?: JsonObject
  prompt_type?: string
  prompt_config?: JsonObject
  meta_data_filter?: JsonObject | null
  similarity_threshold?: number
  vector_similarity_weight?: number
  keywords_similarity_weight?: number
  top_n?: number
  rerank_candidates_count?: number
  top_k?: number
  do_refer?: boolean | number | string
  rerank_id?: string
  tenant_rerank_id?: string | null
  kb_ids?: readonly string[]
  dataset_ids?: readonly string[]
  status?: string
}
export type UpdateChatRequest = Partial<CreateChatRequest> & {
  decision_id?: string | null
  tenant_decision_id?: string | null
}
export type UpdateChatSessionRequest = { name?: string | null }

export type CreateAgentRequest = {
  title: string
  dsl: JsonObject
  description?: string
  permission?: string
  canvas_type?: string
  canvas_category?: string
}
export type UpdateAgentRequest = Partial<CreateAgentRequest> & {
  avatar?: string
  release?: boolean | string
  autosave?: boolean | string | number
  alias?: string
  apply?: boolean | string
}

export type CreateMemoryRequest = {
  name: string
  memory_type: readonly string[]
  embd_id: string
  llm_id: string
  tenant_embd_id?: string
  tenant_llm_id?: string
}
export type UpdateMemoryRequest = Partial<CreateMemoryRequest> & {
  permissions?: string
  memory_size?: number
  forgetting_policy?: string
  temperature?: number
  avatar?: string
  description?: string
  system_prompt?: string
  user_prompt?: string
}

/** A native message event can also contain an execution error converted by the agent server. */
export type AgentInvocation = { session_id: string; event?: never } | {
  session_id: string
  task_id: string
  message_id: string
  created_at: number
  event: string
  data: JsonObject & { content: string }
}

export interface MemoryMessageRequest {
  memory_id: string | readonly string[]
  agent_id: string
  session_id: string
  user_input: string
  agent_response: string
  user_id: string
}
export type MessageListQuery = {
  page?: number
  page_size?: number
  keywords?: string
  agent_id?: string | readonly string[]
}
type MessageScope = {
  memory_id: string | readonly string[]
  agent_id?: string
  session_id?: string
}
export type RecentMessagesQuery = MessageScope & { limit?: number }
export type SearchMessagesQuery = Partial<MessageScope> & {
  user_id?: string
  query?: string
  similarity_threshold?: number
  keywords_similarity_weight?: number
  top_n?: number
}
export type MemoryMessage = JsonObject & { message_id: string; source_id?: string }
export interface MemoryMessageList {
  messages: { message_list: MemoryMessage[]; total_count: number }
  storage_type: string
}

export type Chat = JsonObject & {
  id: string
  name?: string | null
  llm_id: string
  prompt_config: JsonObject | null
  dataset_ids: string[] | null
  kb_names: string[] | null
  keywords_similarity_weight?: number
}
export type Agent = JsonObject & {
  id: string
  title?: string
  dsl?: JsonObject
  canvas_category: string
  permission: string
  release: boolean
}
export type ChatList = { chats: Chat[]; total: number }
export type AgentListItem = JsonObject & { id: string; title?: string; type?: 'agent' | 'compilation_template_group' }
export type AgentList = { canvas: AgentListItem[]; total: number }
export type MemoryListItem = JsonObject & { id: string; name: string; llm_id: string; embd_id: string; permissions: string }
export type MemoryList = { memory_list: MemoryListItem[]; total_count: number }
export type CreatedMemory = JsonObject & { id: string; name: string; memory_type: string[] }

export type BatchDeleteResult = { success_count: number; errors?: string[] }
// Agent deletion returns the Go wrapper as-is, including its capitalized keys.
export type AgentSessionDeleteResult = { Data: BatchDeleteResult | null; Message: string }
export type SessionDeleteResult<K> = K extends 'agent' ? AgentSessionDeleteResult : BatchDeleteResult
export type SessionCreateRequest<K> = { name?: string; user_id?: never } & (K extends 'agent'
  ? { source?: string; agent_version_id?: string }
  : { source?: never; agent_version_id?: never })
export type ChatSession = JsonObject & { id: string; chat_id: string; name?: string; source: string; messages: JsonObject[] | null }
export type AgentSession = JsonObject & { id: string; dialog_id: string; user_id: string; agent_version_id: string | null }
export type SessionDetail<K> = K extends 'agent' ? AgentSession : ChatSession
export type SessionSummary<K> = K extends 'agent' ? JsonObject & { id: string } : ChatSession

export interface OpenAICompletion {
  id: string
  object: string
  created: number
  model: string
  param: JsonValue
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number; completion_tokens_details: JsonObject }
  choices: Array<{
    message: { role: string; content: string; reference?: JsonValue }
    logprobs: JsonValue
    finish_reason: string
    index: number
  }>
}

export type ChatInvocation = JsonObject & { answer: string; session_id: string; id: string }
type CompletionRequest = {
  channel_context?: { channel_id: string; chat_id: string }
  stream?: boolean
  session_id?: string
  question?: string
  query?: string
  messages?: JsonObject[]
}
export type ChatInvocationBody = JsonObject & CompletionRequest & {
  conversation_id?: string
  files?: JsonValue[]
  llm_id?: string
  legacy?: boolean
  thinking?: string
  temperature?: number
  top_p?: number
  frequency_penalty?: number
  presence_penalty?: number
  max_tokens?: number
  store_history_messages?: false
}
export type AgentInvocationBody = CompletionRequest & {
  'openai-compatible'?: boolean
  inputs?: JsonObject
  model?: string
  return_trace?: boolean
  files?: JsonObject[] | JsonObject[][]
}
export type InvocationBody<K = 'agent' | 'chat'> = K extends 'agent' ? AgentInvocationBody : ChatInvocationBody
type Mode<B, Key extends string, Enabled, Disabled> = B extends Record<Key, true> ? Enabled
  : Key extends keyof B ? true extends B[Key] ? Enabled | Disabled : Disabled : Disabled
type InvocationJSON<K, B> = K extends 'agent'
  ? Mode<B, 'openai-compatible', OpenAICompletion, RagFlowResult<AgentInvocation>>
  : RagFlowResult<ChatInvocation>
export type InvocationResult<K, B> = Mode<B, 'stream', Response, InvocationJSON<K, B>>
