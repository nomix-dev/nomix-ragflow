import { Service, type Context } from '@nomix-ai/nomix-harness/plugin'
import type {} from '@nomix-ai/nomix-harness/plugin/agent'
import type {} from '@nomix-ai/nomix-harness/plugin/session'

declare module '@nomix-ai/nomix-harness/plugin' {
  interface Context { businessIdentity: BusinessIdentityRuntime }
}

export interface SessionBusinessIdentityBinding {
  sessionId: string
  /** Stable, tenant-qualified subject supplied by the trusted host. */
  principalId: string
  userAssertion: string
  expiresAtEpochSeconds: number
}
export type ResolvedBusinessIdentity = Readonly<SessionBusinessIdentityBinding>

type SessionOwner = {
  principalId: string
  binding?: { identity: ResolvedBusinessIdentity; timer: NodeJS.Timeout }
}

function unauthenticated() {
  return Object.assign(new Error('No business identity is bound to this Harness session.'), {
    code: 'KNOWLEDGE_UNAUTHENTICATED', status: 401,
  })
}

/** A trusted host binds the assertion. Only the business service verifies it and authorizes operations. */
export class BusinessIdentityRuntime extends Service {
  readonly #sessions = new Map<string, SessionOwner>()
  #disposed = false

  constructor(ctx: Context) {
    super(ctx, 'businessIdentity')
    const forget = (sessionId: string) => {
      this.revokeSession(sessionId)
      this.#sessions.delete(sessionId)
    }
    ctx.on('agent/disposed', ({ agent }) => forget(agent.id))
    ctx.on('session/disposed', session => forget(session.id))
    ctx.effect(() => () => {
      this.#disposed = true
      for (const sessionId of this.#sessions.keys()) forget(sessionId)
    })
  }

  // Cordis can expose the service through a scoped proxy. Keep private state on its owner.
  readonly bindSession = (input: SessionBusinessIdentityBinding): (() => void) => {
    if (this.#disposed) throw unauthenticated()
    const { sessionId, principalId, userAssertion, expiresAtEpochSeconds } = input ?? {}
    if (typeof sessionId !== 'string' || !sessionId || sessionId.trim() !== sessionId ||
        typeof principalId !== 'string' || !principalId || principalId.trim() !== principalId ||
        typeof userAssertion !== 'string' || !userAssertion.trim() || /[\p{Cc}]/u.test(userAssertion) ||
        !Number.isSafeInteger(expiresAtEpochSeconds) || expiresAtEpochSeconds <= Math.floor(Date.now() / 1000)) {
      throw Object.assign(new Error('Session ID, principal ID, user assertion and future expiry are required.'), {
        code: 'KNOWLEDGE_INVALID_INPUT', status: 422,
      })
    }
    const owner = this.#sessions.get(sessionId)
    if (owner && owner.principalId !== principalId) {
      throw Object.assign(new Error('A different principal requires a new Harness session.'), {
        code: 'KNOWLEDGE_FORBIDDEN', status: 403,
      })
    }
    const identity = { sessionId, principalId, expiresAtEpochSeconds, userAssertion: userAssertion.trim() }
    Object.defineProperty(identity, 'userAssertion', { enumerable: false })
    Object.freeze(identity)
    this.revokeSession(sessionId)
    const session: SessionOwner = { principalId }
    this.#sessions.set(sessionId, session)
    session.binding = { identity, timer: this.#schedule(sessionId, expiresAtEpochSeconds) }
    return () => {
      if (this.#sessions.get(sessionId) === session) this.revokeSession(sessionId)
    }
  }

  #schedule(sessionId: string, expires: number): NodeJS.Timeout {
    // Node clamps delays above a signed 32-bit millisecond interval to 1 ms.
    const delay = Math.min(2_147_483_647, expires * 1000 - Date.now())
    return setTimeout(() => {
      const current = this.#sessions.get(sessionId)?.binding
      if (!current) return
      if (expires * 1000 <= Date.now()) this.revokeSession(sessionId)
      else current.timer = this.#schedule(sessionId, expires)
    }, delay).unref()
  }

  readonly revokeSession = (sessionId: string): void => {
    const owner = this.#sessions.get(sessionId)
    if (!owner?.binding) return
    clearTimeout(owner.binding.timer)
    // Revocation drops all credentials. Session ownership ends on disposal.
    delete owner.binding
  }

  readonly resolveUserAssertion = (sessionId: string): ResolvedBusinessIdentity => {
    const binding = this.#sessions.get(sessionId)?.binding
    if (!binding) throw unauthenticated()
    if (binding.identity.expiresAtEpochSeconds * 1000 <= Date.now()) {
      this.revokeSession(sessionId)
      throw unauthenticated()
    }
    return binding.identity
  }
}

export default BusinessIdentityRuntime
