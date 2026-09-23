import { approveEscalation, validateEscalationArgs } from '@deepseek-ai/dsh-sandbox'
import { planTimeoutOverrides, reconcilePickerPatch } from '../../src/native-optimize.ts'
import { parseDocument } from 'yaml'
import { setOwnedConfigOverride } from '../../src/manage-shared.ts'
import { installVisionFeature } from '../../src/vision.ts'
import { BingSearchProvider } from '../../src/web-search-bing.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toolResultOf } from '../../src/session-result.ts'
import { extractActivity } from '../../src/activity-feed.ts'
import { ActivityFeed, type Obs } from '../../src/client/activity.ts'
import { Config } from '../../src/settings.ts'
import { plainConfig, createSettingsScope, afterConfigChange, mutateSettingsNamespace } from '../../src/settings-compat.ts'
import { childModelDefaults, tunePresetPlugins } from '../../src/sub-tune.ts'
import { projectEscalationParameters, normalizeEscalationArguments } from '../../src/sandbox-escalation.ts'
import { installModelProbe } from '../../src/model-probe.ts'
import { RemoteAccessStore } from '../../src/client/store.ts'
import { installMemoryAuto } from '../../src/memory-auto.ts'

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

test('slow model probes preserve concurrent catalog edits and stop after disposal', async () => {
  const originalFetch = globalThis.fetch
  for (const disposeDuringRead of [false, true]) {
    let config: Record<string, any> = { providers: { local: { api: 'openai-completions', baseURL: 'http://audit.invalid/v1', models: [{ id: 'a' }] } } }
    const writes: unknown[] = []
    let release!: () => void
    let started!: () => void
    const requested = new Promise<void>(resolve => { started = resolve })
    const gate = new Promise<void>(resolve => { release = resolve })
    globalThis.fetch = (async () => {
      started(); await gate
      return Response.json({ data: [{ id: 'a', reasoning: { supported: true, toggle: true, efforts: ['low', 'high'] } }] })
    }) as typeof fetch
    const settings = {
      describe: () => [{ ns: 'llm-pi-ai', value: config }],
      mutate: async (_ns: string, ops: { value: unknown }[]) => { writes.push(ops[0]!.value) },
    }
    const fake = { get: () => settings, on: () => () => {}, logger: { info() {}, warn() {} } }
    const scope = { get: () => ({ modelProbe: true }), watch: () => () => {} }
    const stop = installModelProbe(fake as never, scope as never)
    try {
      await requested
      config = { providers: { local: { ...config.providers.local,
        models: [{ id: 'a', reasoningEfforts: { medium: 'manual' } }, { id: 'new-during-probe' }] } } }
      if (disposeDuringRead) stop()
      release()
      await new Promise(resolve => setTimeout(resolve, 30))
      assert.equal(writes.length, 0)
    } finally { stop(); globalThis.fetch = originalFetch }
  }
})

test('capability probes do not rewrite identical non-reasoning compat', async () => {
  const originalFetch = globalThis.fetch
  const writes: unknown[] = []
  globalThis.fetch = (async () => Response.json({ data: [{ id: 'plain', reasoning: { supported: false } }] })) as typeof fetch
  const fake = { get: () => ({ describe: () => [{ ns: 'llm-pi-ai', value: { providers: { local: {
    api: 'openai-completions', baseURL: 'http://audit.invalid/v1', models: [{ id: 'plain',
      compat: { supportsDeveloperRole: false, supportsStore: false } }],
  } } } }], mutate: async (...args: unknown[]) => { writes.push(args) } }), on: () => () => {}, logger: { info() {}, warn() {} } }
  const stop = installModelProbe(fake as never, { get: () => ({ modelProbe: true }), watch: () => () => {} } as never)
  try { await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(writes.length, 0) }
  finally { stop(); globalThis.fetch = originalFetch }
})

test('late settings reads cannot undo a newer saved feature toggle', async () => {
  const previous = globalThis.fetch
  let release!: (value: Response) => void
  globalThis.fetch = (async (_url, init) => init?.method === 'PUT'
    ? Response.json({ value: { activityEnabled: false } })
    : await new Promise<Response>(resolve => { release = resolve })) as typeof fetch
  try {
    const store = new RemoteAccessStore()
    const initial = store.load()
    await store.save({ activityEnabled: false })
    release(Response.json({ value: { activityEnabled: true } }))
    await initial
    assert.equal(store.getSnapshot().value?.activityEnabled, false)
  } finally { globalThis.fetch = previous }
})

test('memory capture works with recall disabled and preserves more than 600 chars', async () => {
  const previous = globalThis.fetch
  const calls: string[] = []
  globalThis.fetch = (async (_url, init) => { calls.push(String(init?.body)); return Response.json({ results: [] }) }) as typeof fetch
  const handlers = new Map<string, (...args: any[]) => any>()
  const fake = { effect: (fn: () => () => void) => fn(), on: (name: string, fn: (...args: any[]) => any) => { handlers.set(name, fn); return () => { handlers.delete(name) } }, logger: { warn() {} } }
  const settings = { memoryEnabled: true, memoryAutoRecall: false, memoryAutoCapture: true,
    mem0Url: 'http://memory.invalid', mem0ApiKey: '', memoryUserId: 'test', memoryAgentId: 'test' }
  const off = installMemoryAuto(fake as never, { get: () => settings } as never)
  try {
    const text = 'x'.repeat(700) + 'IMPORTANT_TAIL'
    const decision = { kind: 'enter', messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text }] }] }
    await handlers.get('agent/pre-step')!({ step: 1, agent: { session: { id: 's' } } }, async () => decision)
    handlers.get('session/event')!({ id: 's' }, { type: 'turn/end', seq: 10 })
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(calls.length, 1)
    assert.ok(calls[0]?.includes('IMPORTANT_TAIL'))
  } finally { off(); globalThis.fetch = previous }
})


test('owned config overlays preserve manual providers and remove only their own rows', () => {
  const doc = parseDocument('- id: web\n  config:\n    searchProvider: custom\n    fetchProvider: custom-fetch\n    timeout: 42\n')
  const baseline = doc.toJS()
  const legacy = () => false
  assert.equal(setOwnedConfigOverride(doc, 'web', 'audit-owner', { searchProvider: 'bing' }, legacy), true)
  assert.deepEqual(doc.toJS()[1].config, { searchProvider: 'bing', fetchProvider: 'custom-fetch', timeout: 42 })
  assert.equal(setOwnedConfigOverride(doc, 'web', 'audit-owner', { searchProvider: 'bing' }, legacy), false)
  assert.equal(setOwnedConfigOverride(doc, 'web', 'audit-owner', undefined, legacy), true)
  assert.deepEqual(doc.toJS(), baseline)
  assert.equal(setOwnedConfigOverride(doc, 'attachment-local', 'image-owner', undefined, legacy), false)
})

test('vision disable restores owned declarations and preserves subsequent manual edits', async () => {
  for (const manual of [false, true]) {
    let pi: any = { providers: { local: { models: [{ id: 'a', input: ['text', 'image', ...(manual ? ['audio'] : [])] }] } } }
    let state = { visionEnabled: false, visionGlobalModel: '', visionModels: [], visionManaged: { 'local/a': ['text'] } }
    const handlers: (() => void)[] = []
    const settings = { describe: () => [{ ns: 'llm-pi-ai', value: pi }], update: async (_ns: string, patch: any) => { pi = patch } }
    const fake: any = { get: () => settings, logger: { warn() {}, info() {} },
      on: () => () => {}, effect: (fn: () => () => void) => { handlers.push(fn()) },
      inject: (_services: string[], fn: (ctx: any) => void) => { fn(fake); return { dispose: () => handlers.forEach(fn => fn()) } } }
    const scope: any = { get: () => state, watch: () => () => {}, update: async (patch: any) => { state = { ...state, ...patch } } }
    const stop = installVisionFeature(fake, scope)
    try {
      await new Promise(resolve => setTimeout(resolve, 30))
      assert.deepEqual(pi.providers.local.models[0].input, manual ? ['text', 'image', 'audio'] : ['text'])
      assert.deepEqual(state.visionManaged, {})
    } finally { stop() }
  }
})


test('timeout overrides leave unowned fields alone and restore across toggles', () => {
  const original = { 'llm-deepseek': { streamIdleTimeoutMs: 42000 }, 'llm-pi-ai': { providers: { a: { timeoutMs: 90000 } } } }
  assert.deepEqual(planTimeoutOverrides(original, 0, {}).operations, {})
  const active = planTimeoutOverrides(original, 100, {})
  const stamped = { 'llm-deepseek': { streamIdleTimeoutMs: 100000 }, 'llm-pi-ai': { providers: { a: { timeoutMs: 100000, streamIdleTimeoutMs: 100000 } } } }
  const restore = planTimeoutOverrides(stamped, 0, active.ledger)
  assert.deepEqual(restore.ledger, {})
  assert.deepEqual(restore.operations['llm-deepseek'], [{ op: 'set', path: ['streamIdleTimeoutMs'], value: 42000 }])
  assert.deepEqual(restore.operations['llm-pi-ai'], [{ op: 'unset', path: ['providers', 'a', 'streamIdleTimeoutMs'] }, { op: 'set', path: ['providers', 'a', 'timeoutMs'], value: 90000 }])
  stamped['llm-deepseek'].streamIdleTimeoutMs = 77777
  assert.equal(planTimeoutOverrides(stamped, 0, active.ledger).operations['llm-deepseek'], undefined)
})


test('upstream 0.1.7 accepts repeated mode but still rejects invalid escalation arguments', async () => {
  const request = { requestedMode: 'danger-full-access', effectiveMode: 'danger-full-access', justification: 'same mode', subject: 'command' }
  assert.equal(await approveEscalation(request as never, {} as never), 'danger-full-access')
  await assert.rejects(approveEscalation({ ...request, requestedMode: 'workspace-write' } as never, {} as never), /not strictly wider/)
  assert.throws(() => validateEscalationArgs('danger-full-access', undefined), /requires a justification/)
})


test('deferred settings writes retain the revision of their source snapshot', async () => {
  const calls: unknown[] = []
  const fake = { get: () => ({ mutate: async (...args: unknown[]) => { calls.push(args) } }) }
  const ops = [{ op: 'set' as const, path: ['providers', 'a', 'models'], value: [] }]
  await mutateSettingsNamespace(fake as never, 'llm-pi-ai', ops, 12)
  assert.deepEqual(calls, [['llm-pi-ai', ops, 12]])
})


test('directory-picker toggles preserve user rows and unrelated insert siblings', () => {
  for (const disabled of [true, false]) {
    const doc = parseDocument(`- id: directory-picker\n  disabled: ${disabled}\n`)
    const original = doc.toJS()
    assert.equal(reconcilePickerPatch(doc, false), false)
    reconcilePickerPatch(doc, true)
    assert.equal(reconcilePickerPatch(doc, true), false)
    reconcilePickerPatch(doc, false)
    assert.deepEqual(doc.toJS(), original)
  }
  const doc = parseDocument('- id: directory-picker\n  disabled: true\n- insert:\n    - id: yp-picker-browse\n      name: browse\n    - id: user-owned\n      name: custom\n')
  reconcilePickerPatch(doc, false)
  assert.deepEqual(doc.toJS(), [{ insert: [{ id: 'user-owned', name: 'custom' }] }])
})


test('scope clears an object-valued recovery ledger with path replacement', async () => {
  const writes: unknown[] = []
  const fake = { get: () => ({ mutate: async (...args: unknown[]) => { writes.push(args) }, update: () => { throw Error('Recursive merge must not be used') } }), fiber: { entry: { options: { id: 'custom-tools' } } } }
  const scope = createSettingsScope(fake as never, {})
  await scope.update({ visionManaged: {}, llmTimeoutManaged: {} })
  assert.deepEqual(writes, [['custom-tools', [{ op: 'set', path: ['visionManaged'], value: {} }, { op: 'set', path: ['llmTimeoutManaged'], value: {} }]]])
})


test('Bing reports an incomplete page as a failure, not an empty successful search', async () => {
  const originalNow = Date.now
  let now = 100000, closed = false
  Date.now = () => { now += 20000; return now }
  const browser = { newTab: async () => ({ id: 'audit' }), navigate: async () => {}, reload: async () => {},
    evaluate: async (_id: string, expression: string) => expression.includes('hasResults') ? JSON.stringify({ hasResults: false, results: 0 }) : '[]',
    closeTab: async () => { closed = true } }
  try {
    await assert.rejects(new BingSearchProvider(browser as never).search({ query: 'audit' }), /未加载出搜索结果页面/)
    assert.equal(closed, true)
  } finally { Date.now = originalNow }
})
