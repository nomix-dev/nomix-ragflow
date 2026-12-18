import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { waitForAudit, stopProfile } from '../scripts/profile-smoke.mjs'

function childProcess() {
  const child = new EventEmitter()
  Object.assign(child, { connected: true, exitCode: null, signalCode: null, send: vi.fn((_message, callback) => callback?.()), kill: vi.fn() })
  return child
}
const ready = { type: 'profile-smoke:ready' }
const result = { type: 'profile-smoke:result', ok: true, checks: { rounds: 2, consumerRemoved: true, recreatedWithoutTools: true } }

describe('parent IPC and finite shutdown', () => {
  it('triggers only after ready and validates the completed audit', async () => {
    const child = childProcess()
    const pending = waitForAudit(child, 100)
    expect(child.send).not.toHaveBeenCalled()
    child.emit('message', ready)
    expect(child.send).toHaveBeenCalledWith({ type: 'profile-smoke:trigger' }, expect.any(Function))
    child.emit('message', result)
    await expect(pending).resolves.toEqual(result.checks)
    expect(child.listenerCount('message')).toBe(0)
  })

  it.each([
    [result, /before ready/],
    [ready, /duplicate ready/, ready],
    [{ ...result, ok: false, error: 'broken invocation' }, /broken invocation/, ready],
    [{ ...result, checks: {} }, /Expected values/, ready],
  ])('rejects malformed/out-of-order/failing handshake %#', async (message, error, first) => {
    const child = childProcess()
    const pending = waitForAudit(child, 100)
    if (first) child.emit('message', first)
    child.emit('message', message)
    await expect(pending).rejects.toThrow(error)
  })

  it('fails on missing result or early CLI exit', async () => {
    const child = childProcess()
    await expect(waitForAudit(child, 10)).rejects.toThrow('timed out')
    const pending = waitForAudit(child, 100)
    child.emit('exit', 1, null)
    await expect(pending).rejects.toThrow('exited before smoke result')
  })

  it('requests graceful shutdown and bounds unresponsive children with force kill', async () => {
    const child = childProcess()
    child.send.mockImplementation(() => { child.exitCode = 0; child.emit('exit', 0, null) })
    await stopProfile(child, 10, 10)
    expect(child.kill).not.toHaveBeenCalled()
    const stuck = childProcess()
    stuck.kill.mockImplementation(signal => { stuck.signalCode = signal; stuck.emit('exit', null, signal) })
    await expect(stopProfile(stuck, 10, 10)).rejects.toThrow('required forced shutdown')
    expect(stuck.kill).toHaveBeenCalledWith('SIGKILL')
    const unkillable = childProcess()
    await expect(stopProfile(unkillable, 10, 10)).rejects.toThrow('did not exit')
  })
})
