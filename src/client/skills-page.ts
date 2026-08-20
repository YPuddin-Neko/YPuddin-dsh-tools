/**
 * Skills 管理 settings page: list, upload, and remove skills through the
 * plugin's own `/ypuddin/skills` route. Skills are discovered from both
 * user-level roots (`~/.agents/skills` and `~/.dsh/skills`), each entry showing
 * its source. Skills can be uploaded as flat `.md` files (each carrying its own
 * `name`/`description` frontmatter) or as a whole bundle folder (`SKILL.md` +
 * resource subdirectories), and still typed by hand. The skill-filesystem
 * provider watches the root and picks changes up live. Registered only while
 * the feature is on.
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/skills-page
 */

import { createElement as h, useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { getJson, putJson, LABEL, ROW, GROW } from './manage-client.ts'
import type { ValueEvent } from './manage-client.ts'

const SKILLS_ROUTE = '/ypuddin/skills'

type SkillRootId = 'agents' | 'dsh'
interface SkillEntry { name: string; root: SkillRootId }
interface SkillSnap { skills: SkillEntry[] }
/** Change event for a file `<input>`; the element carries `.files` and `.value`. */
type FileInputEvent = { currentTarget: HTMLInputElement }

/** Human-readable label for a skill root. */
const ROOT_LABEL: Record<SkillRootId, string> = { agents: '.agents', dsh: '.dsh' }

/** Base64-encode a file's bytes (chunked, so large resources don't overflow the call stack). */
async function fileToB64(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer())
  let bin = ''
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** The Skills 管理 page: the skill entries from both roots, upload (files / bundle folder), and a manual form. */
export function SkillsPage(): ReactNode {
  const [snap, setSnap] = useState<SkillSnap | undefined>(undefined)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [body, setBody] = useState('')
  const [root, setRoot] = useState<SkillRootId>('agents')

  const refresh = useCallback(() => {
    getJson<SkillSnap>(SKILLS_ROUTE).then((s) => { setSnap(s); setErr('') }).catch((e: unknown) => setErr(String(e)))
  }, [])
  useEffect(() => { refresh() }, [refresh])

  /** Run a sequence of PUT mutations, then publish the final snapshot. */
  const runOps = useCallback(async (bodies: object[]) => {
    if (bodies.length === 0) return
    setBusy(true); setErr('')
    try {
      let last: SkillSnap | undefined
      for (const b of bodies) last = await putJson<SkillSnap>(SKILLS_ROUTE, b)
      if (last !== undefined) setSnap(last)
    } catch (e: unknown) { setErr(String(e)) } finally { setBusy(false) }
  }, [])

  const op = useCallback((payload: object) => { void runOps([payload]) }, [runOps])

  /** Upload each picked `.md` file as a flat skill (its own frontmatter names it). */
  const onFiles = useCallback((e: FileInputEvent) => {
    const input = e.currentTarget
    const files = Array.from(input.files ?? [])
    input.value = ''
    if (files.length === 0) return
    void (async () => {
      const bodies = await Promise.all(files.map(async (f) => ({ op: 'add', name: f.name, content: await f.text(), root })))
      await runOps(bodies)
    })()
  }, [runOps, root])

  /** Upload a picked folder as one bundle: strip the top folder, base64 every file. */
  const onFolder = useCallback((e: FileInputEvent) => {
    const input = e.currentTarget
    const files = Array.from(input.files ?? [])
    input.value = ''
    if (files.length === 0) return
    void (async () => {
      const top = files[0].webkitRelativePath.split('/')[0]
      const bundleFiles: { path: string; dataB64: string }[] = []
      for (const f of files) {
        const rel = f.webkitRelativePath.split('/').slice(1).join('/')
        if (rel.length === 0) continue
        bundleFiles.push({ path: rel, dataB64: await fileToB64(f) })
      }
      await runOps([{ op: 'addBundle', name: top, files: bundleFiles, root }])
    })()
  }, [runOps, root])

  if (snap === undefined) {
    return h('section', { className: 'yp-section' },
      h('h2', { className: 'yp-heading' }, 'Skills 管理'),
      h('p', { className: 'yp-intro', role: 'status' }, err.length > 0 ? err : '正在读取……'))
  }

  return h('section', { className: 'yp-section' },
    h('h2', { className: 'yp-heading' }, 'Skills 管理'),
    err.length > 0 ? h('p', { className: 'yp-notice', 'data-kind': 'error', role: 'status', style: { marginBottom: '4px' } }, err) : null,
    h('p', { className: 'yp-intro' }, 'DSH 从 ~/.agents/skills 与 ~/.dsh/skills 两个目录发现 skill,provider 实时监听、增删即时可用。'),

    // ---- Existing skills ----
    h('div', { style: LABEL }, `已有(${String(snap.skills.length)})`),
    ...snap.skills.map((s) => h('div', { key: `${s.root}:${s.name}`, style: ROW },
      h('span', { style: GROW, title: `~/${ROOT_LABEL[s.root]}/skills/${s.name}` },
        s.name, ' ', h('span', { style: { opacity: 0.5, fontSize: '0.85em' } }, ROOT_LABEL[s.root])),
      h('button', { className: 'yp-save', disabled: busy, onClick: () => op({ op: 'delete', name: s.name, root: s.root }) }, '删除'))),
    snap.skills.length === 0 ? h('p', { className: 'yp-hint' }, '(两个 skills 目录里暂无 skill)') : null,

    // ---- Target root selector ----
    h('div', { style: { ...LABEL, display: 'flex', alignItems: 'center', gap: '8px' } },
      '目标目录',
      h('select', {
        className: 'yp-input', value: root, style: { flex: '0 0 auto', minWidth: '120px' },
        onChange: (e: ValueEvent) => setRoot(e.currentTarget.value === 'dsh' ? 'dsh' : 'agents'),
      },
        h('option', { value: 'agents' }, '~/.agents/skills'),
        h('option', { value: 'dsh' }, '~/.dsh/skills'))),

    // ---- Upload ----
    h('div', { style: LABEL }, '上传'),
    h('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' } },
      h('label', { className: 'yp-save', style: { cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1 } }, '选择 .md 文件',
        h('input', { type: 'file', accept: '.md', multiple: true, disabled: busy, style: { display: 'none' }, onChange: onFiles })),
      h('label', { className: 'yp-save', style: { cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1 } }, '选择 bundle 文件夹',
        h('input', {
          type: 'file', disabled: busy, style: { display: 'none' }, onChange: onFolder,
          ref: (el: HTMLInputElement | null) => { if (el !== null) { el.setAttribute('webkitdirectory', ''); el.setAttribute('directory', '') } },
        }))),
    h('p', { className: 'yp-hint' }, '.md=扁平 skill(文件需自带 name/description frontmatter);文件夹=含 SKILL.md 的完整 bundle(带 references/scripts 等资源)。'),

    // ---- Manual ----
    h('div', { style: LABEL }, '手动新建'),
    h('div', { style: { display: 'grid', gap: '6px' } },
      h('input', { className: 'yp-input', placeholder: 'skill 名 (如 my-skill)', value: name, onChange: (e: ValueEvent) => setName(e.currentTarget.value) }),
      h('textarea', { className: 'yp-input', rows: 4, placeholder: '---\nname: my-skill\ndescription: …\n---\n# 正文', value: body, onChange: (e: ValueEvent) => setBody(e.currentTarget.value) }),
      h('button', {
        className: 'yp-save', disabled: busy || name.length === 0, style: { justifySelf: 'start' },
        onClick: () => { op({ op: 'add', name, content: body, root }); setName(''); setBody('') },
      }, '添加 Skill')),
  )
}
