import { resourceId as id, resourceIds as ids, type NativeTransport } from './native-transport.js'
import type { ListResult, NativeQuery, RequestOptions } from './types.js'
import type {
  Agent, AgentList, AgentListQuery, BatchDeleteResult, Chat, ChatList, ChatListQuery, ChatSession,
  CreateAgentRequest, CreateChatRequest, CreateMemoryRequest, CreatedMemory,
  InvocationBody, InvocationResult, MemoryList, SessionCreateRequest, SessionDeleteResult, SessionDetail, SessionSummary,
  MemoryListQuery, MemoryMessage, MemoryMessageList, MemoryMessageRequest, MessageListQuery,
  RecentMessagesQuery, SearchMessagesQuery, SessionDetailOptions, SessionListQuery, SessionTarget,
  UpdateAgentRequest, UpdateChatRequest, UpdateChatSessionRequest, UpdateMemoryRequest,
} from './session-types.js'

const sessionPath = (target: SessionTarget) => {
  if (target.kind !== 'chat' && target.kind !== 'agent') throw new TypeError('Session kind must be chat or agent')
  return `${target.kind === 'chat' ? 'chats' : 'agents'}/${id(target.ownerId)}/sessions`
}

function listFilters(query?: NativeQuery, keys = ['sort']) {
  if (!query) return
  const params = { ...query }
  for (const key of keys) {
    const values = params[key]
    if (Array.isArray(values)) params[key] = values.join(',')
  }
  return params
}

function messagePath(memory: string, message: string) {
  if (typeof message !== 'string' || !/^(0|[1-9][0-9]{0,18})$/u.test(message) || BigInt(message) > 9223372036854775807n) {
    throw new TypeError('message_id must be a non-negative int64 decimal string')
  }
  return `messages/${id(memory)}:${message}`
}

// Go silently ignores unsupported filters and reads only the first value for scalar keys.
const messageFields = {
  list: ['page', 'page_size', 'keywords', 'agent_id'],
  recent: ['memory_id', 'agent_id', 'session_id', 'limit'],
  search: ['memory_id', 'agent_id', 'session_id', 'user_id', 'query', 'top_n', 'similarity_threshold', 'keywords_similarity_weight'],
}

function messageQuery(method: keyof typeof messageFields, query: NativeQuery) {
  const params = { ...query }
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue
    if (!messageFields[method].includes(key)) throw new TypeError(`${method} does not support ${key}`)
    if (Array.isArray(value) && key !== 'memory_id' && !(key === 'agent_id' && method === 'list')) {
      throw new TypeError(`${key} accepts a single value`)
    }
  }
  return params
}

export function sessionResources(http: NativeTransport) {
  const chats = {
    list: (query?: ChatListQuery, options?: RequestOptions) => http.json<ChatList>('GET', 'chats', undefined, listFilters(query), options),
    get: (value: string, options?: RequestOptions) => http.json<Chat>('GET', `chats/${id(value)}`, undefined, undefined, options),
    create: (body: CreateChatRequest, options?: RequestOptions) => http.json<Chat>('POST', 'chats', body, undefined, options),
    update: (value: string, body: UpdateChatRequest, options?: RequestOptions) => http.json<Chat>('PATCH', `chats/${id(value)}`, body, undefined, options),
    delete: (value: string, options?: RequestOptions) => http.json<void>('DELETE', `chats/${id(value)}`, undefined, undefined, options),
    batchDelete: (values: string[], options?: RequestOptions) => http.json<BatchDeleteResult>('DELETE', 'chats', { ids: ids(values), delete_all: false }, undefined, options),
  }

  const agents = {
    list: <const Q extends AgentListQuery = Record<never, never>>(query?: Q, options?: RequestOptions) => {
      const category = query?.canvas_category
      if (query?.type === 'filter' && category !== undefined && (typeof category !== 'string' || category.includes(','))) {
        throw new TypeError('Agent filters accept a single canvas_category')
      }
      const params = listFilters(query, ['owner_ids', 'tags', 'canvas_category', 'sort'])
      return http.json<ListResult<Q, AgentList>>('GET', 'agents', undefined, params, options)
    },
    get: (value: string, options?: RequestOptions) => http.json<Agent & { tenant_id: string; last_publish_time?: number }>('GET', `agents/${id(value)}`, undefined, undefined, options),
    create: (body: CreateAgentRequest, options?: RequestOptions) => http.json<Agent>('POST', 'agents', body, undefined, options),
    update: (value: string, body: UpdateAgentRequest, options?: RequestOptions) => http.json<{ update_time?: number | null }>('PUT', `agents/${id(value)}`, body, undefined, options),
    delete: (value: string, options?: RequestOptions) => http.json<void>('DELETE', `agents/${id(value)}`, undefined, undefined, options),
  }

  const sessions = {
    list: <K extends SessionTarget['kind']>(target: SessionTarget & { kind: K }, query?: SessionListQuery<K>, options?: RequestOptions) => http.json<SessionSummary<K>[]>('GET', sessionPath(target), undefined, listFilters(query), options),
    get: <K extends SessionTarget['kind']>(target: SessionTarget & { kind: K }, value: string, options?: SessionDetailOptions) => {
      const { include_reference, include_prompt, include_dsl } = options ?? {}
      if (target.kind === 'chat' && include_dsl !== undefined) throw new TypeError('include_dsl requires an agent session')
      return http.json<SessionDetail<K>>('GET', `${sessionPath(target)}/${id(value)}`, undefined, { include_reference, include_prompt, include_dsl }, options)
    },
    create: <K extends SessionTarget['kind']>(target: SessionTarget & { kind: K }, body: SessionCreateRequest<K>, options?: RequestOptions) => {
      const payload = target.kind === 'agent' ? { name: body.name, source: body.source, agent_version_id: body.agent_version_id } : { name: body.name }
      return http.json<SessionDetail<K>>('POST', sessionPath(target), payload, undefined, options)
    },
    updateChat: (chatId: string, value: string, body: UpdateChatSessionRequest, options?: RequestOptions) => http.json<ChatSession>('PATCH', `${sessionPath({ kind: 'chat', ownerId: chatId })}/${id(value)}`, body, undefined, options),
    delete: <K extends SessionTarget['kind']>(target: SessionTarget & { kind: K }, values: string[], options?: RequestOptions) => http.json<SessionDeleteResult<K>>('DELETE', sessionPath(target), { ids: ids(values), delete_all: false }, undefined, options),
    invoke: <K extends SessionTarget['kind'], const B extends InvocationBody<K>>(target: SessionTarget & { kind: K }, body: B, options?: RequestOptions) => {
      sessionPath(target)
      const agent = target.kind === 'agent'
      // Go binds JSON fields case-insensitively. Send each mode and target once.
      const reserved = agent ? /^(agent_id|stream|openai-compatible)$/iu : /^(chat_id|stream)$/iu
      const fields = Object.entries(body).filter(([key]) => !reserved.test(key))
      const payload = {
        ...Object.fromEntries(fields),
        [agent ? 'agent_id' : 'chat_id']: target.ownerId,
        stream: body.stream ?? false,
        ...(agent && { 'openai-compatible': body['openai-compatible'] }),
      }
      return http.completion<InvocationResult<K, B>>(agent ? 'agents/chat/completions' : 'chat/completions', payload, options)
    },
  }

  const memories = {
    list: <const Q extends MemoryListQuery = Record<never, never>>(query?: Q, options?: RequestOptions) => {
      if (query?.ids !== undefined) throw new TypeError('The memories endpoint does not support ids')
      return http.json<ListResult<Q, MemoryList>>('GET', 'memories', undefined, query, options)
    },
    getConfig: (value: string, options?: RequestOptions) => http.json<CreatedMemory>('GET', `memories/${id(value)}/config`, undefined, undefined, options),
    create: (body: CreateMemoryRequest, options?: RequestOptions) => http.json<CreatedMemory>('POST', 'memories', body, undefined, options),
    update: (value: string, body: UpdateMemoryRequest, options?: RequestOptions) => http.json<CreatedMemory>('PUT', `memories/${id(value)}`, body, undefined, options),
    delete: (value: string, options?: RequestOptions) => http.json<void>('DELETE', `memories/${id(value)}`, undefined, undefined, options),
  }

  const memoryMessages = {
    list: (value: string, query?: MessageListQuery, options?: RequestOptions) =>
      http.json<MemoryMessageList>('GET', `memories/${id(value)}`, undefined, messageQuery('list', query ?? {}), options),
    create: (body: MemoryMessageRequest, options?: RequestOptions) => {
      const { memory_id, user_id, agent_id, session_id, user_input, agent_response } = body
      return http.json<void>('POST', 'messages', { memory_id, user_id, agent_id, session_id, user_input, agent_response }, undefined, options)
    },
    get: (memory: string, message: string, options?: RequestOptions) => http.json<MemoryMessage>('GET', `${messagePath(memory, message)}/content`, undefined, undefined, options),
    setStatus: (memory: string, message: string, status: boolean, options?: RequestOptions) => http.json<void>('PUT', messagePath(memory, message), { status }, undefined, options),
    delete: (memory: string, message: string, options?: RequestOptions) => http.json<void>('DELETE', messagePath(memory, message), undefined, undefined, options),
    search: (query: SearchMessagesQuery, options?: RequestOptions) =>
      http.json<MemoryMessage[]>('GET', 'messages/search', undefined, messageQuery('search', query), options),
    recent: (query: RecentMessagesQuery, options?: RequestOptions) =>
      http.json<MemoryMessage[]>('GET', 'messages', undefined, messageQuery('recent', query), options),
  }

  return { chats, agents, sessions, memories, memoryMessages }
}
