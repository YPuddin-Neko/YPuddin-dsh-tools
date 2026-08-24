/**
 * 记忆设置 page — the whole memory feature is configured from here, no mem0
 * dashboard needed: server connection (URL + admin key + scope ids), the mem0
 * model configuration (LLM + embedder, proxied to `/configure` and persisted
 * in the server's Postgres), a real add→search round-trip test, and a memory
 * browser (list / search / delete).
 *
 * Two write-only-secret conventions meet here and get the same treatment
 * ("blank = keep"): the plugin masks `mem0ApiKey` reads with a sentinel, and
 * mem0 masks configured model keys as `[redacted]` — the page never round-trips
 * either mask back as a value.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/memory-page
 */

import { createElement as h, useEffect, useState } from 'react'
import { useStore } from './store.ts'
import type { Props, ToolsSettings } from './store.ts'
import { Toggle } from './ui.ts'

const MEMORY_ROUTE = '/ypuddin/memory'
/** Host-side mask for a configured plugin key (config-route.ts MEM0_KEY_MASK). */
const KEY_MASK = '__yp_mem0_key_set__'
/** mem0's own mask for configured secrets in /configure reads. */
const MEM0_REDACTED = '[redacted]'

/**
 * One-click template for `custom_instructions`: mem0's stock extraction prompt
 * writes facts in English, which costs recall when the queries are Chinese.
 */
const CHINESE_EXTRACTION = [
  '用简体中文记录每一条记忆,即使对话中出现英文或代码也用中文陈述。',
  '只保留跨会话仍然成立的信息:用户的偏好与习惯、长期决定与约定、项目的稳定背景。',
  '不要保存:一次性的任务细节、临时状态、寒暄与情绪、大段原文或代码(记结论,不记过程)。',
  '每条写成独立可懂的短句,包含必要的主语与对象。',
].join('\n')

/** One management-route call; throws with the server's message on failure. */
async function memoryOp<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch(MEMORY_ROUTE, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const parsed = await res.json().catch(() => ({})) as T & { error?: string }
  if (!res.ok) throw new Error(parsed.error ?? `HTTP ${String(res.status)}`)
  return parsed
}

/** A labelled text input row. */
function Field(props: {
  label: string
  value: string
  placeholder?: string
  hint?: string
  disabled: boolean
  password?: boolean
  onChange: (value: string) => void
}): ReturnType<typeof h> {
  return h('label', { className: 'yp-field' },
    h('span', { className: 'yp-label' }, props.label),
    h('input', {
      className: 'yp-input',
      type: props.password === true ? 'password' : 'text',
      value: props.value,
      placeholder: props.placeholder ?? '',
      disabled: props.disabled,
      autoComplete: 'off',
      onChange: (event: { currentTarget: { value: string } }) => { props.onChange(event.currentTarget.value) },
    }),
    props.hint !== undefined ? h('p', { className: 'yp-hint' }, props.hint) : null)
}

/**
 * Model-name row: input (with datalist suggestions), a fetch-models button
 * (fetch opens the picker modal), and a test button with its inline result.
 */
function ModelRow(props: {
  label: string
  value: string
  listId: string
  models: string[]
  placeholder: string
  disabled: boolean
  busyList: boolean
  busyTest: boolean
  testText: string
  onChange: (value: string) => void
  onFetch: () => void
  onTest: () => void
}): ReturnType<typeof h> {
  return h('div', { className: 'yp-field' },
    h('span', { className: 'yp-label' }, props.label),
    h('div', { style: { display: 'flex', gap: '8px' } },
      h('input', {
        className: 'yp-input', type: 'text', list: props.listId, style: { flex: 1 },
        value: props.value, placeholder: props.placeholder, disabled: props.disabled, autoComplete: 'off',
        onChange: (event: { currentTarget: { value: string } }) => { props.onChange(event.currentTarget.value) },
      }),
      h('datalist', { id: props.listId }, props.models.map(id => h('option', { key: id, value: id }))),
      h('button', { type: 'button', className: 'yp-save', disabled: props.disabled || props.busyList, onClick: props.onFetch }, props.busyList ? '获取中…' : '获取模型列表'),
      h('button', { type: 'button', className: 'yp-save', disabled: props.disabled || props.busyTest, onClick: props.onTest }, props.busyTest ? '测试中…' : '测试')),
    props.testText.length > 0 ? h('p', { className: 'yp-hint', role: 'status', style: { margin: '4px 0 0' } }, props.testText) : null)
}

/** Centered model-picker modal: search box + scrollable list, click to pick. */
function ModelPicker(props: {
  title: string
  models: string[]
  current: string
  onPick: (id: string) => void
  onClose: () => void
}): ReturnType<typeof h> {
  const [filter, setFilter] = useState('')
  const shown = filter.trim().length === 0
    ? props.models
    : props.models.filter(id => id.toLowerCase().includes(filter.trim().toLowerCase()))
  return h('div', {
    style: { position: 'fixed', inset: 0, zIndex: 2147482600, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center' },
    onClick: props.onClose,
  },
    h('div', {
      style: { width: 'min(520px, 92vw)', maxHeight: '64vh', display: 'flex', flexDirection: 'column', background: 'var(--dsw-alias-bg-layer-1, #222)', border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.35))', borderRadius: '10px', boxShadow: '0 12px 40px rgba(0,0,0,0.4)', padding: '12px' },
      onClick: (event: { stopPropagation: () => void }) => { event.stopPropagation() },
    },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' } },
        h('span', { className: 'yp-label', style: { flex: 1 } }, `${props.title}(${String(props.models.length)} 个,点击选用)`),
        h('button', { type: 'button', className: 'yp-save', style: { padding: '2px 10px' }, onClick: props.onClose }, '×')),
      h('input', {
        className: 'yp-input', type: 'text', placeholder: '输入关键字过滤…', autoFocus: true,
        value: filter,
        onChange: (event: { currentTarget: { value: string } }) => { setFilter(event.currentTarget.value) },
      }),
      h('div', { style: { marginTop: '8px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '2px' } },
        shown.length === 0 ? h('p', { className: 'yp-hint' }, '没有匹配的模型。') : shown.map(id => h('button', {
          key: id, type: 'button',
          style: {
            textAlign: 'left', padding: '6px 10px', borderRadius: '6px', cursor: 'pointer', fontSize: '12.5px',
            border: 'none', color: 'inherit',
            background: id === props.current ? 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.18))' : 'transparent',
          },
          onMouseEnter: (event: { currentTarget: { style: { background: string } } }) => { event.currentTarget.style.background = 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.18))' },
          onMouseLeave: (event: { currentTarget: { style: { background: string } } }) => { event.currentTarget.style.background = id === props.current ? 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.18))' : 'transparent' },
          onClick: () => { props.onPick(id) },
        }, `${id === props.current ? '✓ ' : ''}${id}`)))))
}

/** The recalled/listed memory rows with delete buttons. */
function MemoryRows(props: {
  items: { id: string; memory: string; score?: number; createdAt?: string; agentId?: string }[]
  disabled: boolean
  onRemove: (id: string) => void
}): ReturnType<typeof h> {
  if (props.items.length === 0) return h('p', { className: 'yp-hint' }, '(暂无记忆)')
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
    props.items.map(item => h('div', {
      key: item.id.length > 0 ? item.id : item.memory,
      style: { display: 'flex', alignItems: 'flex-start', gap: '8px', padding: '7px 10px', borderRadius: '7px', background: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.08))' },
    },
      h('span', { style: { flex: 1, minWidth: 0, fontSize: '12.5px', lineHeight: 1.5, wordBreak: 'break-word' } },
        item.memory,
        h('span', { style: { opacity: 0.55, fontSize: '11px', marginLeft: '6px' } },
          [item.agentId !== undefined ? `@${item.agentId}` : '', item.score !== undefined ? `相关度 ${item.score.toFixed(2)}` : '', (item.createdAt ?? '').slice(0, 10)]
            .filter(part => part.length > 0).join(' · '))),
      item.id.length > 0 ? h('button', {
        type: 'button', className: 'yp-save', disabled: props.disabled,
        style: { padding: '2px 8px', fontSize: '11px' },
        onClick: () => { props.onRemove(item.id) },
      }, '删除') : null)))
}

/** The 记忆设置 page. */
export function MemoryPage(props: Props) {
  const snapshot = useStore(props.store)
  const value = snapshot.value
  const writable = snapshot.writable && snapshot.status === 'ready'
  const configured = (value?.mem0Url ?? '').length > 0

  // --- server connection form (synced from the store until edited) ---
  const [url, setUrl] = useState('')
  const [key, setKey] = useState('')
  const [userId, setUserId] = useState('me')
  const [agentId, setAgentId] = useState('dsh')
  const [dirty, setDirty] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | undefined>(undefined)
  const [busy, setBusy] = useState('')
  const keyIsSet = value?.mem0ApiKey === KEY_MASK
  useEffect(() => {
    if (value !== undefined) setRecallLimit(String(value.memoryRecallLimit ?? 6))
  }, [value?.memoryRecallLimit])
  useEffect(() => {
    if (dirty || value === undefined) return
    setUrl(value.mem0Url)
    setKey('')
    setUserId(value.memoryUserId)
    setAgentId(value.memoryAgentId)
  }, [value, dirty])

  // --- status / round-trip test ---
  const [statusText, setStatusText] = useState('')
  const [testResult, setTestResult] = useState<{ added: string[]; hits: { id: string; memory: string; score?: number }[] } | undefined>(undefined)

  // --- mem0 model configuration ---
  const [cfgLoaded, setCfgLoaded] = useState(false)
  const [cfgLoading, setCfgLoading] = useState(false)
  const [cfgError, setCfgError] = useState('')
  const [llmBase, setLlmBase] = useState('')
  const [llmModel, setLlmModel] = useState('')
  const [llmKey, setLlmKey] = useState('')
  const [llmKeySet, setLlmKeySet] = useState(false)
  const [llmProvider, setLlmProvider] = useState('openai')
  const [llmModels, setLlmModels] = useState<string[]>([])
  const [llmTestText, setLlmTestText] = useState('')
  const [embBase, setEmbBase] = useState('')
  const [embModel, setEmbModel] = useState('')
  const [embKey, setEmbKey] = useState('')
  const [embKeySet, setEmbKeySet] = useState(false)
  const [embDims, setEmbDims] = useState('')
  const [embProvider, setEmbProvider] = useState('openai')
  const [embModels, setEmbModels] = useState<string[]>([])
  const [embTestText, setEmbTestText] = useState('')
  /** mem0's top-level custom_instructions — steers what/how facts are extracted. */
  const [instructions, setInstructions] = useState('')
  const [recallLimit, setRecallLimit] = useState('6')
  /** Which model list the picker modal is showing (undefined = closed). */
  const [pickerFor, setPickerFor] = useState<'llm' | 'emb' | undefined>(undefined)

  // --- memory browser ---
  const [browseQuery, setBrowseQuery] = useState('')
  const [browseItems, setBrowseItems] = useState<{ id: string; memory: string; score?: number; createdAt?: string; agentId?: string }[]>([])

  const fail = (err: unknown): void => { setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) }) }
  const run = (name: string, task: () => Promise<void>): void => {
    setBusy(name)
    setNotice(undefined)
    void task().catch(fail).finally(() => { setBusy('') })
  }

  const saveConnection = (): void => {
    run('save', async () => {
      const patch: Partial<ToolsSettings> = { mem0Url: url.trim().replace(/\/+$/, ''), memoryUserId: userId.trim(), memoryAgentId: agentId.trim() }
      if (key.trim().length > 0) patch.mem0ApiKey = key.trim()
      const failure = await props.store.save(patch)
      if (failure !== undefined) throw new Error(failure)
      setDirty(false)
      setKey('')
      setNotice({ kind: 'ok', text: '已保存。' })
    })
  }

  const checkStatus = (): void => {
    run('status', async () => {
      const out = await memoryOp<{ reachable: boolean; authed: boolean; error: string }>({ op: 'status' })
      setStatusText(out.authed
        ? '✓ 服务器可达,认证通过。'
        : out.reachable
          ? `✗ 服务器可达但认证失败:${out.error}`
          : `✗ 服务器不可达:${out.error}`)
    })
  }

  const loadConfig = (silent = false): void => {
    setCfgLoading(true)
    setCfgError('')
    if (!silent) setNotice(undefined)
    void (async () => {
      const out = await memoryOp<{ config?: { llm?: { provider?: string; config?: Record<string, unknown> }; embedder?: { provider?: string; config?: Record<string, unknown> }; custom_instructions?: unknown } }>({ op: 'getConfig' })
      const llm = out.config?.llm
      const emb = out.config?.embedder
      const str = (v: unknown): string => typeof v === 'string' ? v : ''
      setInstructions(str(out.config?.custom_instructions))
      setLlmProvider(llm?.provider ?? 'openai')
      setLlmBase(str(llm?.config?.openai_base_url))
      setLlmModel(str(llm?.config?.model))
      setLlmKeySet(str(llm?.config?.api_key) === MEM0_REDACTED || str(llm?.config?.api_key).length > 0)
      setLlmKey('')
      setEmbProvider(emb?.provider ?? 'openai')
      setEmbBase(str(emb?.config?.openai_base_url))
      setEmbModel(str(emb?.config?.model))
      setEmbKeySet(str(emb?.config?.api_key) === MEM0_REDACTED || str(emb?.config?.api_key).length > 0)
      setEmbKey('')
      const dims = emb?.config?.embedding_dims
      setEmbDims(typeof dims === 'number' ? String(dims) : '')
      setCfgLoaded(true)
      if (!silent) setNotice({ kind: 'ok', text: '已读取 mem0 当前模型配置。' })
    })().catch((err: unknown) => {
      setCfgError(err instanceof Error ? err.message : String(err))
    }).finally(() => { setCfgLoading(false) })
  }

  // Show the model form the moment the page has a configured server — nobody
  // should have to discover a "load config" button to see model settings.
  useEffect(() => {
    if (configured && !cfgLoaded && !cfgLoading && cfgError === '') loadConfig(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configured, cfgLoaded])

  const fetchModels = (kind: 'llm' | 'emb'): void => {
    const baseUrl = (kind === 'llm' ? llmBase : embBase).trim()
    const apiKey = (kind === 'llm' ? llmKey : embKey).trim()
    if (baseUrl.length === 0) { setNotice({ kind: 'error', text: '先填 base_url 再获取模型列表。' }); return }
    run(`models-${kind}`, async () => {
      const out = await memoryOp<{ models: string[] }>({ op: 'models', baseUrl, apiKey, kind })
      if (kind === 'llm') setLlmModels(out.models)
      else setEmbModels(out.models)
      if (out.models.length > 0) setPickerFor(kind)
      else setNotice({ kind: 'error', text: '端点可达,但没有返回任何模型。' })
    })
  }

  const testModel = (kind: 'llm' | 'emb'): void => {
    const baseUrl = (kind === 'llm' ? llmBase : embBase).trim()
    const apiKey = (kind === 'llm' ? llmKey : embKey).trim()
    const model = (kind === 'llm' ? llmModel : embModel).trim()
    const setText = kind === 'llm' ? setLlmTestText : setEmbTestText
    if (baseUrl.length === 0 || model.length === 0) { setNotice({ kind: 'error', text: '先填 base_url 和模型名再测试。' }); return }
    setText('测试中…')
    run(`test-${kind}`, async () => {
      if (kind === 'llm') {
        const out = await memoryOp<{ reply: string; ms: number }>({ op: 'testLlm', baseUrl, apiKey, model, kind })
        setText(`✓ 可用,回复「${out.reply || '(空)'}」,耗时 ${String(out.ms)}ms`)
      } else {
        // Mirror what mem0 does: forward the typed width as `dimensions`, so a
        // matryoshka model is probed at the width it will actually be used at.
        const want = Number(embDims.trim())
        const dims = Number.isInteger(want) && want > 0 ? want : undefined
        const out = await memoryOp<{ dims: number; ms: number; requested?: number; honored?: boolean; note?: string }>(
          { op: 'testEmb', baseUrl, apiKey, model, kind, ...(dims === undefined ? {} : { dims }) })
        if (out.honored === false) {
          // The field must match reality or every insert fails on width.
          setText(`⚠️ ${out.note ?? ''};已把维度改回 ${String(out.dims)},耗时 ${String(out.ms)}ms`)
          setEmbDims(String(out.dims))
        } else if (out.requested !== undefined) {
          setText(`✓ 可用,按 ${String(out.dims)} 维输出(端点支持自定义维度),耗时 ${String(out.ms)}ms`)
        } else {
          setText(`✓ 可用,原生维度 ${String(out.dims)},耗时 ${String(out.ms)}ms(已自动填入)`)
          setEmbDims(String(out.dims))
        }
      }
    })
  }
  // A failed probe surfaces in the footer notice; mirror it inline too.
  useEffect(() => {
    if (notice?.kind === 'error' && busy === '') {
      if (llmTestText === '测试中…') setLlmTestText(`✗ ${notice.text}`)
      if (embTestText === '测试中…') setEmbTestText(`✗ ${notice.text}`)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notice, busy])

  const saveConfig = (): void => {
    run('savecfg', async () => {
      const llmConfig: Record<string, unknown> = {}
      if (llmBase.trim().length > 0) llmConfig.openai_base_url = llmBase.trim()
      if (llmModel.trim().length > 0) llmConfig.model = llmModel.trim()
      if (llmKey.trim().length > 0 && llmKey.trim() !== MEM0_REDACTED) llmConfig.api_key = llmKey.trim()
      const embConfig: Record<string, unknown> = {}
      if (embBase.trim().length > 0) embConfig.openai_base_url = embBase.trim()
      if (embModel.trim().length > 0) embConfig.model = embModel.trim()
      if (embKey.trim().length > 0 && embKey.trim() !== MEM0_REDACTED) embConfig.api_key = embKey.trim()
      const dims = Number(embDims)
      if (embDims.trim().length > 0 && Number.isInteger(dims) && dims > 0) embConfig.embedding_dims = dims
      await memoryOp({ op: 'setConfig', config: {
        llm: { provider: llmProvider, config: llmConfig },
        embedder: { provider: embProvider, config: embConfig },
        custom_instructions: instructions.trim(),
      } })
      setNotice({ kind: 'ok', text: '模型配置已写入 mem0(持久化在其数据库,重启不丢)。' })
    })
  }

  const roundTrip = (): void => {
    setTestResult(undefined)
    run('test', async () => {
      const out = await memoryOp<{ added: { memory: string }[]; hits: { id: string; memory: string; score?: number }[] }>({ op: 'test' })
      setTestResult({ added: out.added.map(item => item.memory), hits: out.hits })
      setNotice({ kind: 'ok', text: '全链路测试完成(提取→入库→语义召回)。' })
    })
  }

  const browse = (searchMode: boolean): void => {
    run('browse', async () => {
      const out = searchMode && browseQuery.trim().length > 0
        ? await memoryOp<{ items: typeof browseItems }>({ op: 'search', query: browseQuery.trim() })
        : await memoryOp<{ items: typeof browseItems }>({ op: 'list' })
      setBrowseItems(out.items)
    })
  }

  const removeItem = (id: string): void => {
    run('remove', async () => {
      await memoryOp({ op: 'remove', id })
      setBrowseItems(items => items.filter(item => item.id !== id))
    })
  }

  const clearOwn = (): void => {
    const uid = value?.memoryUserId ?? ''
    const aid = value?.memoryAgentId ?? ''
    // eslint-disable-next-line no-alert
    if (!window.confirm(`清空本实例的记忆(user_id=${uid} + agent_id=${aid})?其他 agent 的记忆不受影响,此操作不可恢复。`)) return
    run('clear', async () => {
      await memoryOp({ op: 'clear' })
      setBrowseItems([])
      setNotice({ kind: 'ok', text: '本实例的记忆已清空。' })
    })
  }

  const resetStore = (): void => {
    // eslint-disable-next-line no-alert
    if (!window.confirm('⚠️ 重建整个向量库:所有用户、所有 agent(含 AstrBot 等共用方)的记忆全部删除!仅在更换 embedding 模型/维度时使用。确定?')) return
    run('reset', async () => {
      await memoryOp({ op: 'reset' })
      setBrowseItems([])
      setTestResult(undefined)
      setNotice({ kind: 'ok', text: '记忆库已清空重建,可重新「全链路测试」。' })
    })
  }

  const flipTool = (next: boolean): void => {
    run('tool', async () => {
      const failure = await props.store.save({ memoryToolEnabled: next })
      if (failure !== undefined) throw new Error(failure)
    })
  }

  const flipFlag = (field: 'memoryAutoRecall' | 'memoryAutoCapture', next: boolean): void => {
    run('auto', async () => {
      const failure = await props.store.save({ [field]: next } as Partial<ToolsSettings>)
      if (failure !== undefined) throw new Error(failure)
    })
  }

  const saveRecallLimit = (): void => {
    const n = Number(recallLimit)
    if (!Number.isInteger(n) || n < 1 || n > 20) { setNotice({ kind: 'error', text: '每轮注入条数需为 1–20 的整数。' }); return }
    if (n === value?.memoryRecallLimit) return
    run('limit', async () => {
      const failure = await props.store.save({ memoryRecallLimit: n })
      if (failure !== undefined) throw new Error(failure)
    })
  }

  if (snapshot.status === 'loading') {
    return h('section', { className: 'yp-section' },
      h('h2', { className: 'yp-heading' }, '记忆设置'),
      h('p', { className: 'yp-intro', role: 'status' }, '正在读取……'))
  }

  return h('section', { className: 'yp-section' },
    h('h2', { className: 'yp-heading' }, '记忆设置'),
    h('p', { className: 'yp-intro' }, '为 agent 提供跨会话记忆(mem0 后端)。'),
    pickerFor !== undefined ? h(ModelPicker, {
      title: pickerFor === 'llm' ? '选择提取 LLM 模型' : '选择 Embedding 模型',
      models: pickerFor === 'llm' ? llmModels : embModels,
      current: pickerFor === 'llm' ? llmModel : embModel,
      onPick: (id: string) => {
        if (pickerFor === 'llm') setLlmModel(id)
        else setEmbModel(id)
        setPickerFor(undefined)
      },
      onClose: () => { setPickerFor(undefined) },
    }) : null,

    // -- 服务器连接 --
    h('div', { className: 'yp-fields' },
      h(Field, { label: 'mem0 服务器地址', value: url, disabled: !writable, placeholder: 'http://192.168.1.10:8888', onChange: (v: string) => { setDirty(true); setUrl(v) } }),
      h(Field, {
        label: 'API key(ADMIN_API_KEY)', value: key, disabled: !writable, password: true,
        placeholder: keyIsSet ? '已配置(留空保持不变)' : '部署时 .env 里的 ADMIN_API_KEY',
        hint: '仅存于主机侧,浏览器不可读。',
        onChange: (v: string) => { setDirty(true); setKey(v) },
      }),
      h(Field, { label: '用户标识(user_id)', value: userId, disabled: !writable, hint: '同一 user_id 的记忆在所有 agent 间共享。', onChange: (v: string) => { setDirty(true); setUserId(v) } }),
      h(Field, { label: 'Agent 标识(agent_id)', value: agentId, disabled: !writable, hint: '本 DSH 实例存入的记忆会带上此标识。', onChange: (v: string) => { setDirty(true); setAgentId(v) } }),
      h('div', { className: 'yp-field', style: { flexDirection: 'row', alignItems: 'center', gap: '12px' } },
        h('span', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' } },
          h('span', { className: 'yp-label' }, '记忆工具(memory)'),
          h('p', { className: 'yp-hint', style: { margin: 0 } }, '给模型注册 memory 工具(save/search/recent)。')),
        h(Toggle, { checked: value?.memoryToolEnabled !== false, disabled: !writable || busy === 'tool', onChange: (next: boolean) => { flipTool(next) } })),
      h('div', { className: 'yp-field', style: { flexDirection: 'row', alignItems: 'center', gap: '12px' } },
        h('span', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' } },
          h('span', { className: 'yp-label' }, '自动召回'),
          h('p', { className: 'yp-hint', style: { margin: 0 } }, '每轮开始自动检索相关记忆并注入上下文,不依赖模型调工具。')),
        h(Toggle, { checked: value?.memoryAutoRecall !== false, disabled: !writable || busy === 'auto', onChange: (next: boolean) => { flipFlag('memoryAutoRecall', next) } })),
      h('div', { className: 'yp-field', style: { flexDirection: 'row', alignItems: 'center', gap: '12px' } },
        h('span', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' } },
          h('span', { className: 'yp-label' }, '自动采集'),
          h('p', { className: 'yp-hint', style: { margin: 0 } }, '每轮结束把你说的话交给 mem0 提炼入库(后台进行,不拖慢对话)。')),
        h(Toggle, { checked: value?.memoryAutoCapture !== false, disabled: !writable || busy === 'auto', onChange: (next: boolean) => { flipFlag('memoryAutoCapture', next) } })),
      h('label', { className: 'yp-field' },
        h('span', { className: 'yp-label' }, '每轮注入记忆条数'),
        h('input', {
          className: 'yp-input', type: 'number', min: 1, max: 20, step: 1, style: { maxWidth: '120px' },
          value: recallLimit, disabled: !writable,
          onChange: (event: { currentTarget: { value: string } }) => { setRecallLimit(event.currentTarget.value) },
          onBlur: () => { saveRecallLimit() },
        }),
        h('p', { className: 'yp-hint' }, '1–20,越多越全但越占上下文。')),
      h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
        h('button', { type: 'button', className: 'yp-save', disabled: !writable || busy.length > 0, onClick: saveConnection }, busy === 'save' ? '保存中…' : '保存连接'),
        h('button', { type: 'button', className: 'yp-save', disabled: !configured || busy.length > 0, onClick: checkStatus }, busy === 'status' ? '检测中…' : '测试连接'),
        h('button', { type: 'button', className: 'yp-save', disabled: !configured || busy.length > 0, onClick: roundTrip }, busy === 'test' ? '测试中(含模型提取,较慢)…' : '全链路测试')),
      statusText.length > 0 ? h('p', { className: 'yp-hint', role: 'status' }, statusText) : null,
      testResult !== undefined ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
        h('p', { className: 'yp-hint', style: { margin: 0 } }, `提取入库 ${String(testResult.added.length)} 条:${testResult.added.join(' / ') || '(无)'}`),
        h('p', { className: 'yp-hint', style: { margin: 0 } }, `语义召回 ${String(testResult.hits.length)} 条:${testResult.hits.map(hit => hit.memory).join(' / ') || '(无)'}`),
        // Extracted but nothing recalled = the classic dimension mismatch: the
        // collection was created at another model's dimension and rejects
        // today's vectors, so rows land without embeddings.
        testResult.added.length > 0 && testResult.hits.length === 0
          ? h('p', { className: 'yp-hint', 'data-kind': 'error', style: { margin: 0 } },
              '⚠️ 只入库不召回,通常是向量库维度与当前 embedding 模型不符(向量库按首次写入的维度建成)。用下方「重置记忆库」按当前维度重建后重试。')
          : null) : null),

    // -- 模型配置 --
    h('h3', { className: 'yp-heading', style: { fontSize: '13px', marginTop: '18px' } }, '模型配置(mem0 服务器全局)'),
    h('p', { className: 'yp-intro' }, '对所有共用此 mem0 的 agent 生效(如 AstrBot),embedding 全库必须同一个。OpenAI 兼容接口;「获取模型列表」「测试」直连所填端点,保存后以「全链路测试」为准。'),
    h('div', { className: 'yp-fields' },
      !configured
        ? h('p', { className: 'yp-hint' }, '先保存上方服务器连接。')
        : (cfgLoading && !cfgLoaded)
            ? h('p', { className: 'yp-hint', role: 'status' }, '正在读取当前模型配置……')
            : (!cfgLoaded)
                ? h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
                    h('p', { className: 'yp-hint', style: { margin: 0 } }, `读取配置失败:${cfgError}`),
                    h('button', { type: 'button', className: 'yp-save', onClick: () => { loadConfig() } }, '重试'))
                : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                    h('p', { className: 'yp-label', style: { margin: 0 } }, `提取 LLM(provider: ${llmProvider})`),
                    h(Field, { label: 'LLM base_url', value: llmBase, disabled: !writable, placeholder: 'https://api.deepseek.com/v1', onChange: setLlmBase }),
                    h(Field, { label: 'LLM API key', value: llmKey, disabled: !writable, password: true, placeholder: llmKeySet ? '已配置,留空即用已存 key' : 'sk-…', onChange: setLlmKey }),
                    h(ModelRow, {
                      label: 'LLM 模型名', value: llmModel, models: llmModels, listId: 'yp-llm-modellist',
                      placeholder: 'deepseek-chat', disabled: !writable, busyList: busy === 'models-llm', busyTest: busy === 'test-llm',
                      testText: llmTestText,
                      onChange: setLlmModel,
                      onFetch: () => { fetchModels('llm') },
                      onTest: () => { testModel('llm') },
                    }),
                    h('p', { className: 'yp-label', style: { margin: '6px 0 0' } }, `Embedding(provider: ${embProvider})`),
                    h(Field, { label: 'Embedding base_url', value: embBase, disabled: !writable, placeholder: 'https://…/v1', onChange: setEmbBase }),
                    h(Field, { label: 'Embedding API key', value: embKey, disabled: !writable, password: true, placeholder: embKeySet ? '已配置,留空即用已存 key' : '端点不需要就留空', onChange: setEmbKey }),
                    h(ModelRow, {
                      label: 'Embedding 模型名', value: embModel, models: embModels, listId: 'yp-emb-modellist',
                      placeholder: 'bge-m3', disabled: !writable, busyList: busy === 'models-emb', busyTest: busy === 'test-emb',
                      testText: embTestText,
                      onChange: setEmbModel,
                      onFetch: () => { fetchModels('emb') },
                      onTest: () => { testModel('emb') },
                    }),
                    h(Field, { label: 'Embedding 维度', value: embDims, disabled: !writable, placeholder: '留空点「测试」取原生维度', hint: '必填,决定向量库列宽。支持自定义维度的模型(如 Qwen3-Embedding)可填更小值,点「测试」验证端点是否照办;pgvector 索引上限 2000。', onChange: setEmbDims }),
                    h('div', { className: 'yp-field' },
                      h('span', { className: 'yp-label' }, '提取指令(custom_instructions)'),
                      h('textarea', {
                        className: 'yp-input', rows: 3, value: instructions, disabled: !writable,
                        placeholder: '留空用 mem0 默认(英文提取)',
                        style: { resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5 },
                        onChange: (event: { currentTarget: { value: string } }) => { setInstructions(event.currentTarget.value) },
                      }),
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '4px' } },
                        h('button', {
                          type: 'button', className: 'yp-save', style: { padding: '2px 10px', fontSize: '11px' },
                          disabled: !writable,
                          onClick: () => { setInstructions(CHINESE_EXTRACTION) },
                        }, '填入中文提取模板'),
                        h('p', { className: 'yp-hint', style: { margin: 0, flex: 1 } }, '指导提取什么、用什么语言写。默认提取为英文,中文对话建议改中文以免跨语言检索掉召回。'))),
                    h('div', { style: { display: 'flex', gap: '8px' } },
                      h('button', { type: 'button', className: 'yp-save', disabled: !writable || busy === 'savecfg', onClick: saveConfig }, busy === 'savecfg' ? '写入中…' : '保存模型配置'),
                      h('button', { type: 'button', className: 'yp-save', disabled: cfgLoading, onClick: () => { loadConfig() } }, '重新读取')))),

    // -- 记忆浏览 --
    h('h3', { className: 'yp-heading', style: { fontSize: '13px', marginTop: '18px' } }, '记忆浏览'),
    h('div', { className: 'yp-fields' },
      h('div', { style: { display: 'flex', gap: '8px' } },
        h('input', {
          className: 'yp-input', type: 'text', value: browseQuery, placeholder: '语义搜索;留空则列出全部',
          style: { flex: 1 }, disabled: !configured,
          onChange: (event: { currentTarget: { value: string } }) => { setBrowseQuery(event.currentTarget.value) },
        }),
        h('button', { type: 'button', className: 'yp-save', disabled: !configured || busy === 'browse', onClick: () => { browse(true) } }, '搜索'),
        h('button', { type: 'button', className: 'yp-save', disabled: !configured || busy === 'browse', onClick: () => { setBrowseQuery(''); browse(false) } }, '全部')),
      h(MemoryRows, { items: browseItems, disabled: !writable || busy === 'remove', onRemove: removeItem }),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', marginTop: '4px' } },
        h('button', {
          type: 'button', className: 'yp-save', disabled: !writable || busy.length > 0,
          style: { borderColor: '#b45309', color: '#b45309' },
          onClick: clearOwn,
        }, busy === 'clear' ? '清空中…' : '清空本 agent 记忆'),
        h('p', { className: 'yp-hint', style: { margin: 0, flex: 1 } }, '只删本实例(当前 user_id + agent_id)的记忆,不碰共用 mem0 里其他 agent 的。')),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', marginTop: '8px' } },
        h('button', {
          type: 'button', className: 'yp-save', disabled: !writable || busy.length > 0,
          style: { borderColor: '#dc2626', color: '#dc2626' },
          onClick: resetStore,
        }, busy === 'reset' ? '重置中…' : '重置整个记忆库'),
        h('p', { className: 'yp-hint', style: { margin: 0, flex: 1 } }, '⚠️ 所有用户、所有 agent 的记忆全部删除并按当前维度重建;仅换 embedding 模型/维度时用。'))),

    h('div', { className: 'yp-footer' },
      h('p', { className: 'yp-notice', 'data-kind': notice?.kind === 'error' ? 'error' : undefined, role: 'status' },
        snapshot.hint === 'restart' ? '插件已更新,重启 DSH 后生效。' : (notice?.text ?? ''))),
  )
}
