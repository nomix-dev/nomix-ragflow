import { inspect } from 'node:util'
import { Context } from '@nomix-ai/nomix-harness/plugin'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import BusinessIdentityRuntime from '../plugin/business-identity.js'

const now = 1_800_000_000
const input = { sessionId: 'a', principalId: 'tenant/alice', userAssertion: 'secret-assertion', expiresAtEpochSeconds: now + 3600 }
const denied = expect.objectContaining({ code: 'KNOWLEDGE_UNAUTHENTICATED', status: 401 })
let ctx: Context
let runtime: BusinessIdentityRuntime

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(now * 1000)
  ctx = new Context()
  new BusinessIdentityRuntime(ctx)
  runtime = ctx.get('businessIdentity', true)!
})
afterEach(async () => {
  await ctx.fiber.dispose()
  vi.useRealTimers()
})

describe('Cordis businessIdentity', () => {
  it('isolates sessions and redacts credentials in serialization and inspection', () => {
    runtime.bindSession(input)
    expect(() => runtime.resolveUserAssertion('b')).toThrow(denied)
    const resolved = runtime.resolveUserAssertion('a')
    expect(resolved.sessionId).toBe('a')
    expect(resolved.principalId).toBe(input.principalId)
    expect(resolved.userAssertion).toBe(input.userAssertion)
    expect(Object.isFrozen(resolved)).toBe(true)
    expect(JSON.stringify(resolved)).not.toContain(input.userAssertion)
    expect(inspect([resolved, runtime])).not.toContain(input.userAssertion)
  })

  it('keeps each live session assigned to its first principal across release, revocation and expiry', () => {
    const other = { ...input, principalId: 'tenant/bob', userAssertion: 'another-assertion' }
    const rejectSwitch = () => expect(() => runtime.bindSession(other))
      .toThrow(expect.objectContaining({ code: 'KNOWLEDGE_FORBIDDEN', status: 403 }))
    const release = runtime.bindSession(input)
    rejectSwitch()
    expect(runtime.resolveUserAssertion('a').userAssertion).toBe(input.userAssertion)
    release()
    rejectSwitch()
    runtime.bindSession(input)
    runtime.revokeSession('a')
    rejectSwitch()
    runtime.bindSession({ ...input, expiresAtEpochSeconds: now + 1 })
    vi.advanceTimersByTime(1000)
    rejectSwitch()
    expect(() => runtime.resolveUserAssertion('a')).toThrow(denied)
    runtime.bindSession({ ...other, sessionId: 'b' })
    expect(runtime.resolveUserAssertion('b').userAssertion).toBe(other.userAssertion)
  })

  it('releases only the matching binding and permits explicit revocation', () => {
    const old = runtime.bindSession(input)
    const current = runtime.bindSession({ ...input, userAssertion: 'fresh' })
    old()
    expect(runtime.resolveUserAssertion('a').userAssertion).toBe('fresh')
    current()
    current()
    expect(() => runtime.resolveUserAssertion('a')).toThrow(denied)
    runtime.bindSession(input)
    runtime.revokeSession('a')
    expect(() => runtime.resolveUserAssertion('a')).toThrow(denied)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('expires without a lookup, including delays beyond the Node timer range', () => {
    const duration = 3_000_000
    runtime.bindSession({ ...input, expiresAtEpochSeconds: now + duration })
    vi.advanceTimersByTime(duration * 1000 - 1)
    expect(runtime.resolveUserAssertion('a').expiresAtEpochSeconds).toBe(now + duration)
    vi.advanceTimersByTime(1)
    expect(vi.getTimerCount()).toBe(0)
    expect(() => runtime.resolveUserAssertion('a')).toThrow(denied)
  })

  it('rejects expired credentials even when the timer has not run', () => {
    runtime.bindSession(input)
    vi.setSystemTime(input.expiresAtEpochSeconds * 1000)
    expect(() => runtime.resolveUserAssertion('a')).toThrow(denied)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects invalid bindings without exposing credentials', () => {
    for (const patch of [{ sessionId: ' a' }, { principalId: '' }, { principalId: ' user' }, { userAssertion: ' ' }, { userAssertion: 'a\nb' }, { expiresAtEpochSeconds: now }, { expiresAtEpochSeconds: NaN }]) {
      const bind = () => runtime.bindSession({ ...input, ...patch })
      expect(bind).toThrow(expect.objectContaining({ code: 'KNOWLEDGE_INVALID_INPUT', status: 422 }))
      expect(bind).not.toThrow(input.userAssertion)
    }
  })

  it('removes disposed sessions and closes the service on unload', async () => {
    runtime.bindSession(input)
    runtime.bindSession({ ...input, sessionId: 'b' })
    runtime.bindSession({ ...input, sessionId: 'c' })
    ctx.emit('session/disposed', { id: 'a' } as never)
    ctx.emit('agent/disposed', { agent: { id: 'b' } } as never)
    expect(() => runtime.resolveUserAssertion('a')).toThrow(denied)
    expect(() => runtime.resolveUserAssertion('b')).toThrow(denied)
    for (const sessionId of ['a', 'b']) {
      runtime.bindSession({ ...input, sessionId, principalId: 'tenant/bob', userAssertion: 'another-assertion' })
      expect(runtime.resolveUserAssertion(sessionId).principalId).toBe('tenant/bob')
    }
    expect(runtime.resolveUserAssertion('c').sessionId).toBe('c')
    await ctx.fiber.dispose()
    expect(() => runtime.resolveUserAssertion('c')).toThrow(denied)
    expect(() => runtime.bindSession(input)).toThrow(denied)
    expect(vi.getTimerCount()).toBe(0)
  })
})
