import type {} from '@nomix-ai/nomix-harness/plugin/session-projection'
import type {} from '@nomix-ai/nomix-harness/plugin/agent-preset-registry'
import { Schema as z, type Context } from '@nomix-ai/nomix-harness/plugin'
import type { Agent } from '@nomix-ai/nomix-harness/plugin/agent'
import { credentialRef } from '@nomix-ai/nomix-harness/plugin/credentials'
import { RagFlowBusinessClient } from '../src/client.js'
import { definitions, type Toolset } from './tools.js'

export const name = 'nomix-ragflow'
export const inject = ['agents', 'sessionProjections', 'tools', 'credentials', 'spillStore', 'attachments']

export interface Config {
  baseURL: string
  apiKeyRef: string
  agentToolsets: { agentPreset: string; toolset: Toolset }[]
  requestTimeoutMs?: number
  inlineResultMaxBytes?: number
}

export const Config = z.object({
  baseURL: z.string().required(),
  apiKeyRef: z.string().required(),
  agentToolsets: z.array(z.object({
    agentPreset: z.string().required(),
    toolset: z.union(['read', 'write', 'admin'] as const).required(),
  })).required(),
  requestTimeoutMs: z.number().step(1).min(1).default(60_000),
  inlineResultMaxBytes: z.number().step(1).min(1).default(32_768),
}) as unknown as z<Config>

export function apply(ctx: Context, config: Config) {
  const selected = new Map(config.agentToolsets.map(row => [row.agentPreset, row.toolset]))
  if (!selected.size || selected.size !== config.agentToolsets.length || [...selected.keys()].some(key => !key.trim())) {
    throw new TypeError('Choose unique Agent presets for RAGFlow')
  }
  const key = credentialRef(config.apiKeyRef)
  const owned = new Map<Agent, () => void>()
  function install(agent: Agent) {
    const session = agent.session
    // The base profile has session logs but no preset registry projection.
    let preset = ctx.sessionProjections.stateOf(session, 'agentPreset')
    if (preset === undefined) {
      const selectedEvent = session.snapshotEvents().findLast(event => event.type === 'agent-preset/selected')
      preset = selectedEvent?.data.agentPreset ?? session.header.agentPreset ?? null
    }
    const level = preset && selected.get(preset)
    if (!level || owned.has(agent)) return
    const tools = agent.ctx.get('tools', true)
    const credentials = agent.ctx.get('credentials', true)
    if (!tools || !credentials) throw new Error('RAGFlow requires Harness tools and credentials')
    const client = new RagFlowBusinessClient({
      baseURL: config.baseURL, timeoutMs: config.requestTimeoutMs,
      accessToken: async () => (await credentials.resolve(key))?.value.trim() ?? '',
    })
    const release = ctx.effect(() => {
      const disposers: (() => void)[] = []
      const dispose = () => {
        for (const remove of disposers.splice(0).reverse()) remove()
        owned.delete(agent)
      }
      try {
        for (const tool of definitions(agent, client, level, config)) disposers.push(tools.register(tool))
      } catch (error) { dispose(); throw error }
      return dispose
    }, 'ragflow.tools')
    owned.set(agent, () => void release())
  }
  const agent = ctx.get('agent', true)
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'agent-preset/selected') return
    const current = agent ?? ctx.agents.get(session.id)
    if (!current || current.id !== session.id) return
    owned.get(current)?.()
    install(current)
  })
  if (agent) return install(agent)
  for (const current of ctx.agents.list()) install(current)
  ctx.on('agent/created', ({ agent }) => { install(agent); return undefined })
  ctx.on('agent/disposed', ({ agent }) => owned.get(agent)?.())
}
