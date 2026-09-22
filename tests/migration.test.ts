import { AsyncLocalStorage } from 'node:async_hooks'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toolResultOf } from '../src/session-result.ts'
import { extractActivity } from '../src/activity-feed.ts'
import { ActivityFeed, type Obs } from '../src/client/activity.ts'
import { Config } from '../src/settings.ts'
import { plainConfig, createSettingsScope, afterConfigChange } from '../src/settings-compat.ts'
import { childModelDefaults, tunePresetPlugins } from '../src/sub-tune.ts'
import { projectEscalationParameters, normalizeEscalationArguments } from '../src/sandbox-escalation.ts'

function observable<T>(value: T) {
  const listeners = new Set<() => void>()
  return { getSnapshot: () => value, subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }, set: (next: T) => { value = next; for (const fn of [...listeners]) fn() }, listeners }
}

test('v3 and v4 results preserve content, call identity and errors', () => {
  for (const isError of [false, true]) {
    const content = [{ type: 'text', text: 'a' }]
    const flat = { message: { source: { callId: 'c' }, toolCallId: 'c', content, isError } }
    const nested = { message: { source: { callId: 'c' }, content: [{ type: 'tool-result', toolCallId: 'c', content, isError }] } }
    assert.deepEqual(toolResultOf(flat), toolResultOf(nested))
    assert.equal(toolResultOf(flat)?.isError, isError)
  }
  assert.equal(toolResultOf({}), undefined)
})

test('activity reads v4 completion notices and resolves relative sources', () => {
  const events = [
    { type: 'tool/call', seq: 1, time: 10, data: { callId: 'r', name: 'read', arguments: '{"file_path":"hello.txt"}' } },
    { type: 'tool/call', seq: 2, time: 20, data: { callId: 'a', name: 'subagent', arguments: '{"prompt":"check"}' } },
    { type: 'tool/result', seq: 3, time: 30, data: { message: { toolCallId: 'a', content: [{ type: 'text', text: 'started subagent child-1' }], isError: false } } },
    { type: 'user/message', seq: 4, time: 40, data: { content: [{ type: 'text', text: 'Background subagent child-1 finished' }] } },
  ]
  const activity = extractActivity(events, '/test')
  assert.equal(activity.sources[0]?.rel, 'hello.txt')
  assert.equal(activity.agents[0]?.status, 'completed')
  assert.equal(activity.agents[0]?.finishedAt, 40)
  assert.equal(activity.maxSeq, 4)
})

test('current binding controls selected session and pending-interaction status', () => {
  const a = observable({ running: true })
  const b = observable({ running: false })
  const current = observable<{ key?: string; hooks: { session?: Obs<{ running: boolean }> } }>({ key: 'a', hooks: { session: a } })
  const status = observable<ReadonlyMap<string, { running?: boolean; pendingInteraction?: unknown }>>(new Map())
  const feed = new ActivityFeed({ currentBinding: current, sessionStatus: status })
  const off = feed.subscribe(() => {})
  assert.equal(feed.getSnapshot().sessionId, 'a')
  assert.equal(feed.getSnapshot().running, true)
  status.set(new Map([['a', { pendingInteraction: { kind: 'approval' } }]]))
  assert.equal(feed.getSnapshot().waiting, true)
  current.set({ key: 'b', hooks: { session: b } })
  assert.equal(feed.getSnapshot().sessionId, 'b')
  assert.equal(feed.getSnapshot().waiting, false)
  assert.equal(feed.getSnapshot().running, false)
  assert.equal(a.listeners.size, 0)
  const replacement = observable({ running: true })
  current.set({ key: 'b', hooks: { session: replacement } })
  assert.equal(feed.getSnapshot().running, true)
  assert.equal(b.listeners.size, 0)
  current.set({ hooks: {} })
  assert.equal(feed.getSnapshot().sessionId, '')
  off()
  assert.equal(current.listeners.size, 0)
  assert.equal(status.listeners.size, 0)
})

test('Config unwraps volatile values and declares every stored credential secret', () => {
  const value = plainConfig(Config({})) as Record<string, unknown>
  assert.equal(value.activityEnabled, true)
  assert.equal(value.workbenchEnabled, false)
  for (const name of ['mem0ApiKey', 'memoryLlmApiKey', 'memoryEmbApiKey']) assert.equal(Config.dict?.[name]?.meta.role, 'secret')
})

test('scope watches its own Loader updates and writes through the actual entry id', async () => {
  let read = 1
  const handlers = new Map<string, () => void>()
  const writes: unknown[] = []
  const fake = { get: () => ({ update: async (...args: unknown[]) => { writes.push(args) } }), fiber: { entry: { options: { id: 'custom-toolbox' } } }, on: (name: string, fn: () => void) => { handlers.set(name, fn); return () => { handlers.delete(name) } } }
  const scope = createSettingsScope(fake as never, { port: { get: () => read } })
  let seen: number | undefined
  const off = scope.watch(value => { seen = value.port })
  read = 2; handlers.get('loader/volatile-update')?.()
  assert.equal(seen, 2)
  await scope.update({ port: 3 })
  assert.deepEqual(writes, [['custom-toolbox', { port: 3 }]])
  off(); assert.equal(handlers.size, 0)
})

test('child defaults restore prior options and preserve user edits and fork tools', () => {
  const original = [{ id: 'delegation', group: true, name: 'cordis:group', config: [
    { id: 'spawn', name: '@deepseek-ai/dsh-tool-subagent', config: { provider: 'spawn', agentOptions: { model: 'original', maxTokens: 50 } } },
    { id: 'fork', name: '@deepseek-ai/dsh-tool-subagent', config: { provider: 'fork' } },
  ] }]
  const ledger = {}
  const tuned = tunePresetPlugins(original, { provider: 'test', model: 'next' }, ledger, 'standard')
  assert.deepEqual(tunePresetPlugins(tuned, {}, ledger, 'standard'), original)
  const twice = tunePresetPlugins(original, { model: 'next' }, ledger, 'standard') as typeof original
  twice[0]!.config[0]!.config.agentOptions!.model = 'manual'
  const restored = tunePresetPlugins(twice, {}, ledger, 'standard') as typeof original
  assert.equal(restored[0]!.config[0]!.config.agentOptions!.model, 'manual')
  assert.deepEqual(childModelDefaults({ uiOptimize: false, subProvider: 'a', subModel: 'b', subEffort: 'low' }), {})
})

test('third-party escalation repair removes unreachable fields without mutating tools', () => {
  const schema = { type: 'object', properties: { command: { type: 'string' }, sandbox_permissions: { enum: ['workspace-write','danger-full-access'] }, justification: { type: 'string' } }, required: ['command','sandbox_permissions','justification'] }
  const projected = projectEscalationParameters(schema, []) as typeof schema
  assert.deepEqual(projected.required, ['command'])
  assert.equal(projected.properties.sandbox_permissions, undefined)
  assert.ok(schema.properties.sandbox_permissions)
  assert.deepEqual(normalizeEscalationArguments({ command: 'pwd', sandbox_permissions: 'danger-full-access', justification: '' }, []), { command: 'pwd' })
  const args = { command: 'pwd', sandbox_permissions: 'danger-full-access', justification: 'needed' }
  assert.equal(normalizeEscalationArguments(args, ['danger-full-access']), args)
})


test('configuration follow-ups leave the notifying HMR async context', async () => {
  const transaction = new AsyncLocalStorage<boolean>()
  await transaction.run(true, async () => {
    assert.equal(transaction.getStore(), true)
    await afterConfigChange(async () => { assert.equal(transaction.getStore(), undefined) })
  })
})
