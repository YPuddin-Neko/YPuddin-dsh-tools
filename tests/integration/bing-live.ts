import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { HeadlessBrowser } from '../../src/browser-host.ts'
import { BingSearchProvider } from '../../src/web-search-bing.ts'
// Always use a fresh anonymous profile, regardless of the caller's DSH_HOME.
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'yp-dsh-bing-audit-'))
mkdirSync('output/playwright',{recursive:true})
const browser = new HeadlessBrowser(() => '')
const close = browser.closeTab.bind(browser)
browser.closeTab = async id => {
  const state = await browser.evaluate(id, `JSON.stringify({url:location.href,title:document.title,ready:document.readyState,html:document.documentElement.outerHTML.slice(-2000),text:document.body?.innerText?.slice(0,1600),classes:[...document.querySelectorAll('#b_results>li')].map(e=>e.className)})`).catch(String)
  writeFileSync('output/playwright/bing-page-state.json', String(state))
  return close(id)
}
try {
  const result = await new BingSearchProvider(browser).search({ query: 'DeepSeek Harness GitHub', maxResults: 3 })
  assert.ok(result.sources.length > 0, 'Bing must return actual parsed sources')
  assert.ok(result.sources.every(source => /^https?:\/\//.test(source.url)))
  console.log(JSON.stringify({ anonymousSearch: true, sources: result.sources.map(source => ({ title: source.title, url: source.url })), rewardsTested: false }))
} finally { browser.dispose() }
