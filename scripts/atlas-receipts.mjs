// Run with the Vite server listening on port 5176.
import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'

const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || undefined,
  args: ['--use-angle=swiftshader', '--enable-unsafe-webgpu'],
})
const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 } })
const page = await context.newPage()
page.setDefaultTimeout(20000)
const metrics = page.locator('#metrics')
const status = page.locator('#status')
const errors = []
page.on('pageerror', e => errors.push(e.message))
page.on('console', msg => { if (['warning', 'error'].includes(msg.type())) console.error(msg.text()) })
const url = new URL('world.html', process.env.ATLAS_URL ?? 'https://localhost:5176/')
if (process.env.ATLAS_BACKEND) url.searchParams.set('backend', process.env.ATLAS_BACKEND)

async function waitForFrame(lod, backend = '') {
  await page.waitForFunction(({ lod, backend }) => {
    const m = document.querySelector('#metrics').value
    return m.includes('LOD ' + lod) && m.includes(backend) && document.querySelector('#status').hidden
  }, { lod, backend })
}

try {
  await page.goto(url.href)
  await waitForFrame(0)
  for (const [lod, name] of ['national', 'regional', 'metro'].entries()) {
    await page.locator('[data-view=' + name + ']').click()
    await waitForFrame(lod)
    await page.waitForTimeout(1600)
    console.log(name + ': ' + (await metrics.innerText()).replaceAll('\n', ' | '))
    if (process.env.ATLAS_RECEIPTS === '1') await page.screenshot({ path: 'docs/receipts/koh/' + name + '.png' })
  }

  const other = await context.newPage()
  await other.goto('about:blank')
  await page.bringToFront()
  await waitForFrame(2)
  await other.close()
  await page.reload()
  await waitForFrame(0)

  // Inject an actual WebGL context loss, then restore and verify a new canvas
  // and the original metro view. This does not simulate WebGPU device loss.
  url.searchParams.set('backend', 'webgl')
  await page.goto(url.href)
  await waitForFrame(0, 'WebGL 2')
  await page.locator('[data-view=metro]').click()
  await waitForFrame(2, 'WebGL 2')
  const oldCanvas = await page.locator('canvas').elementHandle()
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas')
    const extension = canvas.getContext('webgl2').getExtension('WEBGL_lose_context')
    if (!extension) throw new Error('WEBGL_lose_context unavailable')
    canvas.addEventListener('webglcontextlost', () => setTimeout(() => extension.restoreContext(), 1100), { once: true })
    extension.loseContext()
  })
  await status.waitFor({ state: 'visible' })
  await oldCanvas.waitForElementState('hidden')
  await waitForFrame(2, 'WebGL 2')
  console.log('Tab switch, refresh and forced WebGL loss/restore: passed')

  if (process.env.ATLAS_TEST_WEBGPU === '1') {
    await page.addInitScript(() => {
      if (!globalThis.GPUAdapter) return
      const requestDevice = GPUAdapter.prototype.requestDevice
      GPUAdapter.prototype.requestDevice = async function (...args) {
        const device = await requestDevice.apply(this, args)
        globalThis.atlasTestDevice = device
        return device
      }
    })
    url.searchParams.delete('backend')
    await page.goto(url.href)
    await waitForFrame(0, 'WebGPU')
    const gpuCanvas = await page.locator('canvas').elementHandle()
    await page.evaluate(() => globalThis.atlasTestDevice.destroy())
    await gpuCanvas.waitForElementState('hidden')
    await waitForFrame(0, 'WebGL 2')
    console.log('Forced WebGPU device destruction and WebGL fallback: passed')
  }
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
