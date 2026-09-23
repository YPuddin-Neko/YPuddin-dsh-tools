/** Native background-job output viewer; never creates a new shell. */
export function buildJobPanel(owner: string, jobId: string, callId: string, onClose: () => void): { el: HTMLElement; setActive(active: boolean): void; dispose(): void } {
  const el = document.createElement('div')
  el.className = 'yp-wb-job'
  Object.assign(el.style, { display: 'flex', flexDirection: 'column', minHeight: '0', height: '100%', padding: '10px', boxSizing: 'border-box' })
  const title = document.createElement('strong')
  title.textContent = jobId
  title.style.flex = '1'
  const status = document.createElement('div')
  status.style.fontSize = '12px'
  status.setAttribute('role', 'status')
  const close = document.createElement('button')
  close.className = 'yp-wb-btn'
  close.type = 'button'; close.textContent = '返回终端'; close.onclick = onClose
  const bar = document.createElement('div')
  Object.assign(bar.style, { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' })
  bar.append(title, close)
  const text = document.createElement('pre')
  Object.assign(text.style, { overflow: 'auto', minHeight: '0', flex: '1', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: '12px', lineHeight: '1.6' })
  el.append(bar, status, text)
  let active = false, disposed = false, timer: ReturnType<typeof setTimeout> | undefined, request: AbortController | undefined
  const poll = async (): Promise<void> => {
    if (!active || disposed) return
    const controller = new AbortController()
    request = controller
    try {
      const res = await fetch('/ypuddin/workbench', { method: 'PUT', headers: { 'content-type': 'application/json' },
        signal: controller.signal, body: JSON.stringify({ op: 'jobOutput', sessionId: owner, jobId, callId }) })
      const result = await res.json() as { text?: string; status?: string; error?: string }
      if (!res.ok) throw new Error(result.error ?? `HTTP ${res.status}`)
      if (disposed || controller.signal.aborted) return
      const atEnd = text.scrollTop + text.clientHeight >= text.scrollHeight - 20
      text.textContent = result.text ?? ''
      const labels: Record<string, string> = { running: '运行中', completed: '已完成', failed: '失败', killed: '已终止', cancelled: '已取消', stopping: '正在停止' }
      status.textContent = labels[result.status ?? ''] ?? result.status ?? ''
      if (atEnd) text.scrollTop = text.scrollHeight
    } catch (error) {
      if (!disposed && !controller.signal.aborted) status.textContent = error instanceof Error ? error.message : String(error)
    } finally {
      if (request === controller) request = undefined
      if (active && !disposed && !controller.signal.aborted) timer = setTimeout(() => { void poll() }, 1000)
    }
  }
  return { el,
    setActive(next) {
      if (active === next || disposed) return
      active = next; clearTimeout(timer); request?.abort()
      if (active) void poll()
    },
    dispose() { disposed = true; active = false; clearTimeout(timer); request?.abort(); el.remove() },
  }
}
