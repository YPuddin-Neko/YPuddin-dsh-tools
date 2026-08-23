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
 * Model-name row: input (with datalist suggestions), a fetch-models button, a
 * test button with its inline result, and clickable chips for the fetched
 * models (the datalist alone is easy to miss).
 */
function ModelRow(props: {
  label: string
  value: string
  models: string[]
  listId: string
  placeholder: string
  disabled: boolean
  busyList: boolean
  busyTest: boolean
  testText: string
  onChange: (value: string) => void
  onFetch: () => void
  onTest: () => void
}): ReturnType<typeof h> {
  const shown = props.models.slice(0, 12)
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
    shown.length > 0 ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '5px', marginTop: '6px' } },
      shown.map(id => h('button', {
        key: id, type: 'button',
        style: { fontSize: '11px', padding: '2px 8px', borderRadius: '99px', cursor: 'pointer', border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.35))', background: id === props.value ? 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.18))' : 'transparent', color: 'inherit' },
        onClick: () => { props.onChange(id) },
      }, id)),
      props.models.length > shown.length ? h('span', { className: 'yp-hint', style: { alignSelf: 'center', margin: 0 } }, `等 ${String(props.models.length)} 个(输入框内可搜索补全)`) : null) : null,
    props.testText.length > 0 ? h('p', { className: 'yp-hint', role: 'status', style: { margin: '4px 0 0' } }, props.testText) : null)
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
      const out = await memoryOp<{ config?: { llm?: { provider?: string; config?: Record<string, unknown> }; embedder?: { provider?: string; config?: Record<string, unknown> } } }>({ op: 'getConfig' })
      const llm = out.config?.llm
      const emb = out.config?.embedder
      const str = (v: unknown): string => typeof v === 'string' ? v : ''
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
      const out = await memoryOp<{ models: string[] }>({ op: 'models', baseUrl, apiKey })
      if (kind === 'llm') setLlmModels(out.models)
      else setEmbModels(out.models)
      setNotice(out.models.length > 0
        ? { kind: 'ok', text: `获取到 ${String(out.models.length)} 个模型,点击下方模型名可直接填入。` }
        : { kind: 'error', text: '端点可达,但没有返回任何模型。' })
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
        const out = await memoryOp<{ reply: string; ms: number }>({ op: 'testLlm', baseUrl, apiKey, model })
        setText(`✓ 可用,回复「${out.reply || '(空)'}」,耗时 ${String(out.ms)}ms`)
      } else {
        const out = await memoryOp<{ dims: number; ms: number }>({ op: 'testEmb', baseUrl, apiKey, model })
        setText(`✓ 可用,实测维度 ${String(out.dims)},耗时 ${String(out.ms)}ms(已自动填入维度)`)
        setEmbDims(String(out.dims))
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
      await memoryOp({ op: 'setConfig', config: { llm: { provider: llmProvider, config: llmConfig }, embedder: { provider: embProvider, config: embConfig } } })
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

  const flipTool = (next: boolean): void => {
    run('tool', async () => {
      const failure = await props.store.save({ memoryToolEnabled: next })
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
    h('p', { className: 'yp-intro' }, '跨会话长期记忆,后端为你自托管的 mem0 服务器。模型配置直接写入 mem0(无需其 dashboard);agent 通过 memory 工具查存记忆。'),

    // -- 服务器连接 --
    h('div', { className: 'yp-fields' },
      h(Field, { label: 'mem0 服务器地址', value: url, disabled: !writable, placeholder: 'http://192.168.1.10:8888', onChange: (v: string) => { setDirty(true); setUrl(v) } }),
      h(Field, {
        label: 'API key(ADMIN_API_KEY)', value: key, disabled: !writable, password: true,
        placeholder: keyIsSet ? '已配置(留空保持不变)' : '部署时 .env 里的 ADMIN_API_KEY',
        hint: 'key 只保存在主机侧,浏览器端不可读;模型配置的写入需要管理员 key。',
        onChange: (v: string) => { setDirty(true); setKey(v) },
      }),
      h(Field, { label: '用户标识(user_id)', value: userId, disabled: !writable, hint: '同一 user_id 的记忆在所有 agent 间共享。', onChange: (v: string) => { setDirty(true); setUserId(v) } }),
      h(Field, { label: 'Agent 标识(agent_id)', value: agentId, disabled: !writable, hint: '本 DSH 实例存入的记忆会带上此标识。', onChange: (v: string) => { setDirty(true); setAgentId(v) } }),
      h('div', { className: 'yp-field', style: { flexDirection: 'row', alignItems: 'center', gap: '12px' } },
        h('span', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' } },
          h('span', { className: 'yp-label' }, '记忆工具(memory)'),
          h('p', { className: 'yp-hint', style: { margin: 0 } }, '注册给模型的 memory 工具(save/search/recent),关掉则模型不可查存记忆。')),
        h(Toggle, { checked: value?.memoryToolEnabled !== false, disabled: !writable || busy === 'tool', onChange: (next: boolean) => { flipTool(next) } })),
      h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
        h('button', { type: 'button', className: 'yp-save', disabled: !writable || busy.length > 0, onClick: saveConnection }, busy === 'save' ? '保存中…' : '保存连接'),
        h('button', { type: 'button', className: 'yp-save', disabled: !configured || busy.length > 0, onClick: checkStatus }, busy === 'status' ? '检测中…' : '测试连接'),
        h('button', { type: 'button', className: 'yp-save', disabled: !configured || busy.length > 0, onClick: roundTrip }, busy === 'test' ? '测试中(含模型提取,较慢)…' : '全链路测试')),
      statusText.length > 0 ? h('p', { className: 'yp-hint', role: 'status' }, statusText) : null,
      testResult !== undefined ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
        h('p', { className: 'yp-hint', style: { margin: 0 } }, `提取入库 ${String(testResult.added.length)} 条:${testResult.added.join(' / ') || '(无)'}`),
        h('p', { className: 'yp-hint', style: { margin: 0 } }, `语义召回 ${String(testResult.hits.length)} 条:${testResult.hits.map(hit => hit.memory).join(' / ') || '(无)'}`)) : null),

    // -- 模型配置 --
    h('h3', { className: 'yp-heading', style: { fontSize: '13px', marginTop: '18px' } }, '模型配置(写入 mem0)'),
    h('p', { className: 'yp-intro' }, 'mem0 用「提取 LLM」把对话蒸馏成事实、用「embedding 模型」做语义检索,均为 OpenAI 兼容接口,base_url/模型名/key 自由指定。「获取模型列表」和「测试」直接探测你填的端点,不经过 mem0;写进 mem0 之后的连通以「全链路测试」为准。'),
    h('div', { className: 'yp-fields' },
      !configured
        ? h('p', { className: 'yp-hint' }, '先在上方保存 mem0 服务器连接,这里会自动读取当前模型配置。')
        : (cfgLoading && !cfgLoaded)
            ? h('p', { className: 'yp-hint', role: 'status' }, '正在读取当前模型配置……')
            : (!cfgLoaded)
                ? h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
                    h('p', { className: 'yp-hint', style: { margin: 0 } }, `读取配置失败:${cfgError}`),
                    h('button', { type: 'button', className: 'yp-save', onClick: () => { loadConfig() } }, '重试'))
                : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                    h('p', { className: 'yp-label', style: { margin: 0 } }, `提取 LLM(provider: ${llmProvider})`),
                    h(Field, { label: 'LLM base_url', value: llmBase, disabled: !writable, placeholder: 'https://api.deepseek.com/v1', onChange: setLlmBase }),
                    h(Field, { label: 'LLM API key', value: llmKey, disabled: !writable, password: true, placeholder: llmKeySet ? '已配置(留空保持不变;获取列表/测试需重新填入)' : 'sk-…', onChange: setLlmKey }),
                    h(ModelRow, {
                      label: 'LLM 模型名', value: llmModel, models: llmModels, listId: 'yp-llm-modellist',
                      placeholder: 'deepseek-chat', disabled: !writable, busyList: busy === 'models-llm', busyTest: busy === 'test-llm',
                      testText: llmTestText,
                      onChange: setLlmModel,
                      onFetch: () => { fetchModels('llm') },
                      onTest: () => { testModel('llm') },
                    }),
                    h('p', { className: 'yp-label', style: { margin: '6px 0 0' } }, `Embedding(provider: ${embProvider})`),
                    h(Field, { label: 'Embedding base_url', value: embBase, disabled: !writable, placeholder: 'http://ollama:11434/v1(注意:mem0 容器视角的地址)', onChange: setEmbBase }),
                    h(Field, { label: 'Embedding API key', value: embKey, disabled: !writable, password: true, placeholder: embKeySet ? '已配置(留空保持不变;获取列表/测试需重新填入)' : '端点不需要就留空', onChange: setEmbKey }),
                    h(ModelRow, {
                      label: 'Embedding 模型名', value: embModel, models: embModels, listId: 'yp-emb-modellist',
                      placeholder: 'bge-m3', disabled: !writable, busyList: busy === 'models-emb', busyTest: busy === 'test-emb',
                      testText: embTestText,
                      onChange: setEmbModel,
                      onFetch: () => { fetchModels('emb') },
                      onTest: () => { testModel('emb') },
                    }),
                    h(Field, { label: 'Embedding 维度', value: embDims, disabled: !writable, placeholder: '点上方「测试」自动实测填入', hint: '⚠️ 维度随模型定,配错检索直接失效;换 embedding 模型 = 旧记忆向量作废,需清库重嵌入,请慎重。', onChange: setEmbDims }),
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
      h(MemoryRows, { items: browseItems, disabled: !writable || busy === 'remove', onRemove: removeItem })),

    h('div', { className: 'yp-footer' },
      h('p', { className: 'yp-notice', 'data-kind': notice?.kind === 'error' ? 'error' : undefined, role: 'status' },
        snapshot.hint === 'restart' ? '插件已更新,重启 DSH 后生效。' : (notice?.text ?? ''))),
  )
}
