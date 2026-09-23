// Run through playwright-cli run-code --filename=tests/browser/stardew-icons.browser.js
// against an authenticated, isolated 3197 host with an empty Chinese session.
(async (page) => {
  if (!page.url().startsWith('http://127.0.0.1:3197/')) throw new Error('Isolated host 3197 required')
  // Read-only proof that this host owns the disposable test workspace.
  const markerResponse = await page.request.put('http://127.0.0.1:3197/ypuddin/workbench', {data:{op:'read',sessionId:'session-audit-a',rel:'.audit/environment.json'}})
  if (!markerResponse.ok()) throw Error('Isolated workspace marker missing; refusing mutations')
  const audit = JSON.parse((await markerResponse.json()).content)
  if (audit.purpose !== 'ypuddin-dsh-tools-isolated-audit-v1' || audit.origin !== 'http://127.0.0.1:3197') throw Error('Wrong audit environment')
  const assert = (ok, message) => { if (!ok) throw new Error(message) }
  const report = []
  const errors = []
  const onError = error => errors.push(error.message)
  page.on('pageerror', onError)
  const settings = await page.evaluate(async () => (await (await fetch('/ypuddin/settings')).json()).value)
  assert(settings.themeEnabled && settings.themeActive === 'stardew', 'Stardew test profile required')
  const wasDark = await page.locator('body').evaluate(e => e.hasAttribute('data-ds-dark-theme'))
  const dismiss = async () => {
    const later = page.getByRole('button', { name: '稍后配置', exact: true })
    // The credential prompt mounts after the session and theme bootstrap.
    await later.waitFor({ state: 'visible', timeout: 2000 }).catch(() => undefined)
    if (await later.isVisible()) await later.click()
  }
  const appearance = async name => {
    await page.keyboard.press('Escape')
    await dismiss()
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('button', { name: '通用设置', exact: true }).click()
    await page.getByRole('button', { name, exact: true }).click()
    await page.getByRole('button', { name: '关闭', exact: true }).click()
    await page.waitForFunction(dark => document.body.hasAttribute('data-ds-dark-theme') === dark, name === '深色')
  }
  const patchTheme = async enabled => {
    const result = await page.evaluate(async themeEnabled => {
      const response = await fetch('/ypuddin/settings', { method: 'PUT',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ themeEnabled }) })
      return response.status
    }, enabled)
    assert(result === 200, 'Theme setting failed')
    await page.reload()
    await page.locator("button[aria-haspopup='menu']:has(> svg[class*='_seatIcon'])").waitFor()
    await dismiss()
    await page.waitForFunction(on => document.body.hasAttribute('data-yp-stardew') === on, enabled)
    if (enabled) await page.waitForSelector('button[data-yp-sv-preset]:not([role=menuitem])')
  }
  const menuRows = () => page.getByRole('menuitem').evaluateAll(rows => rows.map(row => {
    const glyph = row.querySelector('[class*="_itemIcon"]')
    return { name: row.textContent, icon: row.getAttribute('data-yp-sv-icon'),
      before: getComputedStyle(row, '::before').content,
      glyph: glyph?.getAttribute('data-yp-sv-icon'),
      background: glyph ? getComputedStyle(glyph, '::before').backgroundImage : null,
      check: row.querySelector('[class*="_check"]') ? getComputedStyle(row.querySelector('[class*="_check"]')).display : null }
  }))
  try {
    await dismiss()
    await page.keyboard.press('Escape')
    const expand = page.getByRole('button', { name: '打开侧边栏', exact: true })
    if (await expand.isVisible()) await expand.click()
    const expected = { '标准模式': 'deco-junimo', 'PTC 模式': 'deco-gear',
      '轻量模式': 'star-gold', '极简模式': 'deco-chest', '创造模式': 'deco-command' }
    for (const [name, suffix] of [['浅色', 'light'], ['深色', 'dark']]) {
      await appearance(name)
      await page.getByRole('button', { name: '标准模式', exact: true }).click()
      await page.waitForFunction(() => document.querySelectorAll('[role=menuitem][data-yp-sv-preset]').length === 5)
      const rows = await page.getByRole('menuitem').evaluateAll(es => es.map(e => {
        const title = e.querySelector('[class*="_itemName"]')
        const s = getComputedStyle(e), p = getComputedStyle(e, '::before'), r = e.getBoundingClientRect(), tr = title.getBoundingClientRect()
        const iconCenter = r.top + parseFloat(s.borderTopWidth) + parseFloat(s.paddingTop) + parseFloat(p.marginTop) + parseFloat(p.height) / 2
        return { name: title.textContent, icon: e.getAttribute('data-yp-sv-icon'),
          background: p.backgroundImage, alignment: Math.abs(iconCenter - tr.top - tr.height / 2),
          check: e.querySelector('[class*="_check"]') ? getComputedStyle(e.querySelector('[class*="_check"]')).display : null }
      }))
      for (const row of rows) {
        assert(row.icon === expected[row.name], `${name}: wrong icon for ${row.name}`)
        assert(row.alignment <= 1, `${name}: icon misalignment ${row.name}: ${row.alignment}`)
        assert(row.background.includes(`${row.icon}.png`), `${name}: missing image`)
      }
      assert(rows[0].check !== null && rows[0].check !== 'none', 'Selected mode check disappeared')
      const loaded = await page.evaluate(async urls => Promise.all(urls.map(async url => {
        const img = new Image(); img.src = url; await img.decode(); return img.naturalWidth > 0
      })), rows.map(row => row.background.slice(5, -2)))
      assert(loaded.every(Boolean), 'Icon asset missing')
      await page.screenshot({ path: `output/playwright/stardew-modes-${suffix}.png` })
      report.push({ test: `preset icons ${name}`, rows })
      await page.keyboard.press('Escape')
      const plugins = page.getByRole('button', { name: '插件', exact: true })
      const glyph = await plugins.locator('[class*="_panelGlyph"]').evaluate(e => ({
        image: getComputedStyle(e, '::before').backgroundImage,
        svg: getComputedStyle(e.querySelector('svg')).display,
      }))
      assert(glyph.image.includes('deco-command.png') && glyph.svg === 'none', 'Plugin icon missing or doubled')
      await page.getByRole('button', { name: '收起侧边栏', exact: true }).click()
      await page.waitForFunction(() => document.querySelector('[aria-label="插件"]').getBoundingClientRect().width === 36)
      await plugins.screenshot({ path: `output/playwright/stardew-plugin-collapsed-${suffix}.png` })
      const collapsed = await plugins.locator('[class*="_panelGlyph"]').evaluate(e => ({
        width: getComputedStyle(e, '::before').width, image: getComputedStyle(e, '::before').backgroundImage,
      }))
      assert(collapsed.image.includes('deco-command.png') && collapsed.width === '18px', 'Collapsed plugin icon missing')
      await page.getByRole('button', { name: '打开侧边栏', exact: true }).click()
      report.push({ test: `plugin expanded/collapsed ${name}`, glyph, collapsed })
    }
    // Exercise actual selection, not just CSS: the trigger must track the chosen preset.
    for (const name of ['PTC 模式', '轻量模式', '极简模式', '创造模式', '标准模式']) {
      await page.locator('button[data-yp-sv-preset]:not([role=menuitem])').click()
      await page.getByRole('menuitem', { name: new RegExp(`^${name}`) }).click()
      await page.getByRole('button', { name, exact: true }).waitFor()
      await page.waitForFunction(icon => document.querySelector('button[data-yp-sv-preset]:not([role=menuitem])')?.getAttribute('data-yp-sv-icon') === icon, expected[name])
      report.push({ test: `select ${name}`, passed: true })
    }
    await page.getByRole('button', { name: '访问模式，当前：工作区内修改', exact: true }).click()
    await page.getByRole('menuitem', { name: '仅可查看', exact: true }).waitFor()
    const permissionRows = await menuRows()
    assert(permissionRows.every(row => row.icon === null && row.before === 'none'), 'Preset icons leaked into permissions')
    assert(permissionRows.map(row => row.glyph).join(',') === 'perm-view,perm-write,perm-full', 'Permission icons missing')
    assert(permissionRows[1].check !== null && permissionRows[1].check !== 'none', 'Permission check disappeared')
    await page.screenshot({ path: 'output/playwright/stardew-permissions-regression.png' })
    report.push({ test: 'permissions no duplicate icons', permissionRows })
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '选择工作区', exact: true }).click()
    await page.getByRole('menuitem', { name: '添加工作区…', exact: true }).waitFor()
    const workspaceRows = await menuRows()
    assert(workspaceRows.every(row => row.icon === null && row.before === 'none'), 'Preset icons leaked into workspaces')
    assert(workspaceRows.every(row => ['deco-chest', 'deco-plus'].includes(row.glyph)), 'Workspace icon missing')
    report.push({ test: 'workspace menu', workspaceRows })
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '视图选项', exact: true }).click()
    await page.getByRole('menu').waitFor()
    const view = await page.getByRole('menu').evaluate(e => ({ tagged: e.querySelectorAll('[data-yp-sv-icon]').length,
      extra: [...e.querySelectorAll('[role^=menuitem]')].filter(row => getComputedStyle(row, '::before').content !== 'none').length }))
    assert(view.tagged === 0 && view.extra === 0, 'Icons leaked into view options')
    report.push({ test: 'unrelated view menu', ...view })
    await page.keyboard.press('Escape')
    await patchTheme(false)
    assert(await page.locator('[data-yp-sv-icon]').count() === 0, 'Icon tags survived theme disable')
    await page.getByRole('button', { name: '标准模式', exact: true }).click()
    assert((await menuRows()).every(row => row.before === 'none'), 'Preset icons survived theme disable')
    await page.keyboard.press('Escape')
    const nativeIcon = await page.getByRole('button', { name: '插件', exact: true }).locator('[class*="_panelGlyph"] svg').isVisible()
    assert(nativeIcon, 'Native plugin icon not restored')
    report.push({ test: 'theme disabled restores native icons', passed: true })
    assert(errors.length === 0, `Page errors: ${errors.join('; ')}`)
    return { checks: report, pageErrors: errors }
  } finally {
    await page.keyboard.press('Escape')
    const seat = page.locator("button[aria-haspopup='menu']:has(> svg[class*='_seatIcon'])")
    if (await seat.isVisible() && (await seat.textContent()).trim() !== '标准模式') {
      await seat.click()
      await page.getByRole('menuitem', { name: /^标准模式/ }).click()
    }
    await patchTheme(true)
    await appearance(wasDark ? '深色' : '浅色')
    page.off('pageerror', onError)
  }
})
