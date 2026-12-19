import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { savedHistoryNotice } from '../source/turn-card-anchor.js'

const require = createRequire(path.join(process.env.LOCALAPPDATA, 'hermes/source-archive/hermes-agent-main/package.json'))
const { chromium } = require('playwright')

test('a late history error fits above the composer without changing the saved reading offset', async t => {
  const browser = await chromium.launch({ headless: true, args: ['--disable-extensions'] })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.route('**/*', route => route.abort())
  await page.setContent('<style>*{margin:0}main{overflow:auto;height:400px}section{display:flex;position:relative;flex-direction:column;gap:16px;line-height:21px}article{height:1000px}aside{height:160px}</style>' +
    '<main><section data-slot="aui_turn-pair"><article>Response</article></section><aside></aside></main>')
  for (const width of [620, 220]) {
    const result = await page.evaluate(({ width, source }) => {
      const show = new Function('return ' + source)()
      const surface = document.querySelector('main')
      surface.style.width = width + 'px'
      const before = surface.scrollHeight
      surface.scrollTop = before - surface.clientHeight
      const notice = show(surface, null, 'history', 'ru')
      const during = surface.scrollHeight
      const box = notice.getBoundingClientRect()
      const top = document.querySelector('article').getBoundingClientRect().bottom
      const displayed = box.height > 0 && box.top >= top && box.bottom <= top + 32 &&
        box.right <= width && notice.checkVisibility()
      const updated = show(surface, notice, 'limit', 'en')
      const translated = updated.textContent.includes('too large')
      show(surface, updated, null, 'en')
      return { before, during, after: surface.scrollHeight, displayed, translated }
    }, { width, source: savedHistoryNotice.toString() })
    assert.equal(result.during, result.before)
    assert.equal(result.after, result.before)
    assert(result.displayed && result.translated)
  }
})
