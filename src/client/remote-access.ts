/**
 * 远程访问 settings page: the listen port and the client-IP allowlist. Registered
 * only while remote access is on (the card chip is the way in). The controls go
 * read-only on a remote connection — who may connect stays a physical-machine
 * decision — and the host validator's rejection is the authority behind the
 * lightweight checks here.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/remote-access
 */

import { createElement, useEffect, useState } from 'react'
import { useStore } from './store.ts'
import type { Props } from './store.ts'

/**
 * Mirror of the host-side entry validation: exact IPv4 checked here, IPv6
 * shape-checked loosely — the host validator is authoritative and its
 * rejection message surfaces through save().
 */
function isValidAllowlistEntry(entry: string): boolean {
  const [address, prefix, ...rest] = entry.split('/')
  if (address === undefined || address.length === 0 || rest.length > 0) return false
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address)
  if (v4 !== null) {
    if (v4.slice(1).some(part => Number(part) > 255)) return false
    if (prefix === undefined) return true
    return /^\d{1,2}$/.test(prefix) && Number(prefix) <= 32
  }
  if (!address.includes(':') || !/^[0-9a-f:.]+$/i.test(address)) return false
  if (prefix === undefined) return true
  return /^\d{1,3}$/.test(prefix) && Number(prefix) <= 128
}

/** Split a textarea allowlist into entries on newlines or commas, trimmed and non-empty. */
function splitAllowlist(text: string): string[] {
  return text.split(/[\n,]/).map(item => item.trim()).filter(item => item.length > 0)
}

/** The 远程访问 page: port + allowlist form, read-only for remote clients. */
export function RemoteSettingsPage(props: Props) {
  const snapshot = useStore(props.store)
  const [port, setPort] = useState('')
  const [ips, setIps] = useState('')
  const [dirty, setDirty] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | undefined>(undefined)
  useEffect(() => {
    if (snapshot.value === undefined || dirty) return
    setPort(String(snapshot.value.port))
    setIps(snapshot.value.allowedClientIps.join('\n'))
  }, [snapshot.value?.port, snapshot.value?.allowedClientIps.join('|'), dirty])
  // The remote-access controls (who may connect) stay a physical-machine
  // decision, so a remote client sees them read-only.
  const writable = snapshot.writable && snapshot.status === 'ready' && snapshot.tier === 'local'
  const save = async () => {
    const parsedPort = Number(port)
    const entries = splitAllowlist(ips)
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      setNotice({ kind: 'error', text: '端口必须是 1 到 65535 的整数。' })
      return
    }
    const bad = entries.find(entry => !isValidAllowlistEntry(entry))
    if (bad !== undefined) {
      setNotice({ kind: 'error', text: `「${bad}」不是有效的 IP 或 CIDR,例如 192.168.1.20 或 192.168.1.0/24。` })
      return
    }
    const failure = await props.store.save({ port: parsedPort, allowedClientIps: entries })
    if (failure !== undefined) {
      setNotice({ kind: 'error', text: failure })
      return
    }
    setDirty(false)
    setNotice({ kind: 'ok', text: entries.length === 0 ? '已保存;白名单为空时不会监听。' : '已保存,立即生效。' })
  }
  return createElement('section', { className: 'yp-section' },
    createElement('h2', { className: 'yp-heading' }, '远程访问'),
    createElement('p', { className: 'yp-intro' }, '仅白名单内的设备可通过 http://<本机局域网 IP>:<监听端口> 访问本面板;设置保存后立即生效。'),
    createElement('div', { className: 'yp-fields' },
      createElement('label', { className: 'yp-field' },
        createElement('span', { className: 'yp-label' }, '监听端口'),
        createElement('input', { className: 'yp-input', value: port, disabled: !writable, onChange: (event: { currentTarget: { value: string } }) => { setDirty(true); setPort(event.currentTarget.value) } }),
        createElement('p', { className: 'yp-hint' }, '默认 3081;不能与 DSH 本体端口相同。'),
      ),
      createElement('label', { className: 'yp-field' },
        createElement('span', { className: 'yp-label' }, '客户端 IP 白名单'),
        createElement('textarea', { className: 'yp-input', rows: 4, value: ips, disabled: !writable, placeholder: '192.168.1.20\n192.168.1.0/24', onChange: (event: { currentTarget: { value: string } }) => { setDirty(true); setIps(event.currentTarget.value) } }),
        createElement('p', { className: 'yp-hint' }, '每行一条,支持 IPv4 / IPv6 / CIDR 网段;为空时不监听。'),
      ),
    ),
    createElement('div', { className: 'yp-footer' },
      createElement('p', { className: 'yp-notice', 'data-kind': notice?.kind === 'error' ? 'error' : undefined, role: 'status' },
        !writable
          ? (snapshot.hint === 'restart' ? '插件已更新,重启 DSH 后生效。' : '远程连接为只读;端口和白名单只能在运行 DSH 的那台电脑上修改。')
          : (snapshot.hint === 'restart' ? '插件已更新,重启 DSH 后生效。' : (notice?.text ?? ''))),
      createElement('button', { type: 'button', className: 'yp-save', disabled: !writable, onClick: () => { void save() } }, '保存'),
    ),
  )
}
