import { createHash, randomUUID } from 'node:crypto'
import type { Agent } from '@nomix-ai/nomix-harness/plugin/agent'
import { HarnessError } from '@nomix-ai/nomix-harness/plugin/llm'
import { defineTool, type ToolDefinition } from '@nomix-ai/nomix-harness/plugin/tools'
import type { JsonValue } from '@nomix-ai/nomix-harness/plugin/util-values'
import type { Config } from './index.js'
import { operations } from './manifest.js'
import type { KnowledgeOperations } from './service.js'

export type Toolset = 'read' | 'write' | 'admin'

export function definitions(agent: Agent, level: Toolset, config: Config): ToolDefinition[] {
  const ctx = agent.ctx
  const knowledge = ctx.get('knowledge', true)!
  const visible = operations.filter(op =>
    (op.risk === 'read' || level === 'admin' || op.risk === level) && knowledge.supports(op.key))
  return visible.map(op => {
    const name = op.tool
    const description = op.key === 'requestDownload'
      ? 'Check whether the user can download the document in the business application.'
      : 'Knowledge: ' + name.slice(10).replaceAll('_', ' ') + '. Use authorized business IDs only.'
    return defineTool({
      name, description,
      parameters: { input: { type: 'object', properties: op.parameters, additionalProperties: false, required: true } },
      timeoutMs: config.requestTimeoutMs,
      isConcurrencySafe: () => !op.write,
      output: { schema: { type: 'json' }, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(args, exec) {
        if (exec.agent !== agent) throw new HarnessError('Wrong knowledge session', 'INVALID_ARGS')
        const { signal, callId } = exec
        const sessionId = agent.id
        signal.throwIfAborted()
        try {
          const credentials = ctx.get('credentials', true)
          if (!credentials) throw new Error('Missing credentials')
          const input: Record<string, unknown> = { ...args.input }
          const values: unknown[] = []
          if (op.pathKey) {
            values.push(input[op.pathKey])
            delete input[op.pathKey]
          }
          if (op.input) values.push(input)
          values.push(op.write ? {
            signal, idempotencyKey: createHash('sha256').update(JSON.stringify([sessionId, callId, name])).digest('hex'),
          } : { signal })
          return await knowledge.execute({
            credentials, sessionId, toolCallId: callId, requestId: randomUUID(), signal,
          }, op.key, ...values as Parameters<KnowledgeOperations[typeof op.key]>) as JsonValue
        } catch (error) {
          signal.throwIfAborted()
          const status = (error as { status?: number } | null)?.status
          const message = status === 401 ? 'Knowledge authentication required' : status === 403 ? 'Knowledge access denied' : 'Knowledge request failed'
          throw new HarnessError(message, 'KNOWLEDGE_REQUEST_FAILED')
        }
      },
    })
  })
}
