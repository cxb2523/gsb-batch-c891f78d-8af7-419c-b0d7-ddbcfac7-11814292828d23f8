// 浏览器端到端自检：在真实 WebGL 渲染器上驱动 createWorld，验证
//   1) 删除后相框 / 可命中目标 / 纹理占用与相册列表一致；
//   2) 快速连续上传 + 删除时，过期加载不会挂到相框；
//   3) 重建相册与重建世界后，相框数量与内容完整、无残留。
// 第 4 条需求（抓取中被删除）由 test/gallery.test.mjs 直接驱动 gallery.frame() 验证，
// 因为纯 DOM 测试无法在不接摄像头的前提下稳定复现捏合手势。
//
// 用法（先启动 dev server，例如 pnpm dev）：
//   node scripts/gallery-e2e.mjs http://127.0.0.1:5173/
//
// 使用本机已安装的 Chromium（优先 Playwright 缓存，其次系统 Chrome/Edge），
// 通过 DevTools 协议驱动，不额外安装 npm 依赖。退出码 0 表示全部通过。
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const target = process.argv[2] || 'http://127.0.0.1:5173/'
const candidates = [
  'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1254/chrome-win64/chrome.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
]
const executable = candidates.find(candidate => existsSync(candidate))
if (!executable) {
  console.error('未找到 Chromium / Chrome / Edge，候选路径：\n' + candidates.join('\n'))
  process.exit(2)
}

const profile = mkdtempSync(join(tmpdir(), 'aurora-e2e-'))
const port = 9333
const child = spawn(executable, [
  '--headless=new', '--no-sandbox', '--disable-gpu-sandbox',
  '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist', '--enable-webgl',
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  'about:blank',
], { stdio: 'ignore', windowsHide: true })

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function fetchJson(url, attempts = 60) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await fetch(url)
      if (response.ok) return response.json()
    } catch {}
    await sleep(150)
  }
  throw new Error(`无法连接 DevTools: ${url}`)
}

// 直接连接“页面级” websocket，避免多会话消息路由的复杂度
class Page {
  constructor(socket) {
    this.socket = socket
    this.nextId = 1
    this.pending = new Map()
    this.errors = []
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data)
      if (message.id !== undefined) {
        const entry = this.pending.get(message.id)
        this.pending.delete(message.id)
        if (message.error) entry?.reject(new Error(JSON.stringify(message.error)))
        else entry?.resolve(message.result)
        return
      }
      if (message.method === 'Runtime.exceptionThrown') {
        this.errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text)
      }
      if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
        const text = message.params.entry.text || ''
        if (!/favicon|Failed to load resource/i.test(text)) this.errors.push(text)
      }
    })
  }
  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.socket.send(JSON.stringify({ id, method, params }))
    })
  }
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true, userGesture: true,
    })
    if (result.exceptionDetails) {
      const details = result.exceptionDetails
      throw new Error(details.exception?.description || details.text)
    }
    return result.result.value
  }
  close() { try { this.socket.close() } catch {} }
}

let failures = 0
function check(name, condition, detail) {
  if (condition) console.log(`  PASS  ${name}`)
  else { failures++; console.log(`  FAIL  ${name}${detail === undefined ? '' : ' → ' + JSON.stringify(detail)}`) }
}

async function main() {
  // 等 DevTools HTTP 接口就绪后，找到页面目标自己的 websocket 地址
  await fetchJson(`http://127.0.0.1:${port}/json/version`)
  let pageInfo = null
  for (let attempt = 0; attempt < 40 && !pageInfo; attempt++) {
    const list = await fetchJson(`http://127.0.0.1:${port}/json/list`).catch(() => [])
    pageInfo = list.find(entry => entry.type === 'page')
    if (!pageInfo) await sleep(150)
  }
  if (!pageInfo) throw new Error('没有可用的页面目标')

  const socket = new WebSocket(pageInfo.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  const page = new Page(socket)
  await page.send('Page.enable')
  await page.send('Runtime.enable')
  await page.send('Log.enable')
  await page.send('Page.navigate', { url: target })

  // 等应用挂载
  for (let attempt = 0; attempt < 100; attempt++) {
    const ready = await page.evaluate(`Boolean(document.querySelector('.world canvas'))`).catch(() => false)
    if (ready) break
    await sleep(200)
  }
  await page.evaluate(`document.querySelector('.intro-skip')?.click()`)
  await sleep(1500)
  check('页面场景已渲染', await page.evaluate(`Boolean(document.querySelector('.world canvas'))`))

  // 在页面里新建一个独立世界，使用真实的 createWorld + 真实 WebGL 渲染器
  await page.evaluate(`(async () => {
    const { createWorld } = await import('/src/scene.js')
    const host = document.createElement('div')
    host.style.cssText = 'position:fixed;left:0;top:0;width:640px;height:480px;z-index:-1'
    document.body.append(host)
    // TextureLoader 需要真正可解码的图片；用 canvas 生成不同尺寸的 data URL
    const imageUrl = (size, tint) => {
      const canvas = document.createElement('canvas')
      canvas.width = size
      canvas.height = size
      const context = canvas.getContext('2d')
      context.fillStyle = tint
      context.fillRect(0, 0, size, size)
      return canvas.toDataURL('image/png')
    }
    window.__e2eSeq = 0
    const make = (size = 64) => ({ id: 'p' + (++window.__e2eSeq), name: 'photo', url: imageUrl(size, '#3a5f7d') })
    const photos = [make(), make(96), make(48)]
    const config = { particles: 1000, boxes: 0, bells: 0, primary: '#ffd98a', accent: '#ff5964', box1: '#a02a41', box2: '#2d7561', bellColor: '#f2c14e' }
    const hand = { current: { x: .5, y: .5, present: false, gesture: 'idle' } }
    const world = createWorld(host, { lite: true, config, hand, audio: { current: 0 }, onStatus() {}, photos })
    window.__e2e = { world, hand, photos, host, config, make, imageUrl }
  })()`)
  await sleep(900)

  const initial = await page.evaluate(`window.__e2e.world.galleryState()`)
  check('初始相框数 = 列表数', initial.cards === 3, initial.cards)
  check('初始可命中目标 = 列表数', initial.targets === 3, initial.targets)
  check('初始 root 子节点 = 列表数', initial.rootChildren === 3, initial.rootChildren)
  check('每张相框占用 5 份几何', initial.live.geometries === 15, initial.live.geometries)
  check('初始纹理全部加载完成', initial.loadedTextures === 3, initial.loadedTextures)
  const initialMemory = await page.evaluate(`window.__e2e.world.memory()`)
  check('初始显存记录中有相框纹理', initialMemory.textures >= 3, initialMemory)

  // --- 需求一：删除 / 替换 ---
  await page.evaluate(`(() => {
    const state = window.__e2e.world.galleryState()
    const victim = state.ids[0]
    window.__e2e.victim = victim
    // 保持测试快照与页面内的相册列表一致
    window.__e2e.photos = window.__e2e.photos.filter(photo => photo.id !== victim)
    window.__e2e.world.photos(window.__e2e.photos)
  })()`)
  await sleep(500)
  const afterDelete = await page.evaluate(`window.__e2e.world.galleryState()`)
  check('删除后相框数 -1', afterDelete.cards === 2, afterDelete.cards)
  check('删除后可命中目标 -1', afterDelete.targets === 2, afterDelete.targets)
  check('删除后 root 子节点 -1', afterDelete.rootChildren === 2, afterDelete.rootChildren)
  check('被删 id 不再存在', !afterDelete.ids.includes((await page.evaluate('window.__e2e.victim'))), afterDelete.ids)
  check('删除释放了纹理', afterDelete.stats.texturesDisposed >= 1, afterDelete.stats.texturesDisposed)
  check('删除释放了材质与几何',
    afterDelete.stats.materialsDisposed >= 5 && afterDelete.stats.geometriesDisposed >= 5,
    afterDelete.stats)
  check('活跃几何与列表一致', afterDelete.live.geometries === 10, afterDelete.live.geometries)
  const deleteMemory = await page.evaluate(`window.__e2e.world.memory()`)
  check('删除后显存纹理数下降', deleteMemory.textures < initialMemory.textures,
    { before: initialMemory.textures, after: deleteMemory.textures })
  check('删除后显存几何数下降', deleteMemory.geometries < initialMemory.geometries,
    { before: initialMemory.geometries, after: deleteMemory.geometries })

  // 替换：同一 id 换 URL，编号（布点）保持不变
  await page.evaluate(`(() => {
    const state = window.__e2e.world.galleryState()
    const target = state.ids[0]
    window.__e2e.replaceId = target
    window.__e2e.replaceHome = state.positions.find(entry => entry.id === target).home
    const photos = window.__e2e.photos.map(photo => photo.id === target
      ? { ...photo, url: window.__e2e.imageUrl(80, '#7d4a3a') }
      : photo)
    window.__e2e.photos = photos
    window.__e2e.world.photos(photos)
  })()`)
  await sleep(900)
  const afterReplace = await page.evaluate(`window.__e2e.world.galleryState()`)
  const replacedHome = await page.evaluate(`window.__e2e.replaceHome`)
  const replacedId = await page.evaluate(`window.__e2e.replaceId`)
  check('替换后相框数不变', afterReplace.cards === 2, afterReplace.cards)
  check('替换后布点不变',
    JSON.stringify(afterReplace.positions.find(entry => entry.id === replacedId)?.home) === JSON.stringify(replacedHome),
    { afterReplace: afterReplace.positions, replacedHome })
  check('替换后纹理仍完整加载', afterReplace.loadedTextures === 2, afterReplace.loadedTextures)

  // --- 需求二：快速连续上传 + 删除 ---
  await page.evaluate(`(() => {
    const { world, make } = window.__e2e
    const base = window.__e2e.photos
    const burst = [make(), make(), make(), make()]
    window.__e2e.burst = burst
    // 同一 tick 内连续三次刷新列表：加 4 张 → 删 2 张 → 再删 1 张
    world.photos(base.concat(burst))
    world.photos(base.concat(burst.slice(0, 2)))
    world.photos(base.concat(burst.slice(0, 1)))
  })()`)
  await sleep(1500)
  const burstState = await page.evaluate(`window.__e2e.world.galleryState()`)
  check('并发增删后相框数 = 最终列表数', burstState.cards === 3, burstState.cards)
  check('并发增删后可命中目标 = 最终列表数', burstState.targets === 3, burstState.targets)
  check('并发增删后 root 子节点 = 最终列表数', burstState.rootChildren === 3, burstState.rootChildren)
  check('并发增删后无残留待加载', burstState.pendingLoads === 0, burstState.pendingLoads)
  check('未使用的并发上传被标记为过期丢弃或已释放',
    burstState.stats.staleLoadsDiscarded + burstState.stats.cardsDestroyed >= 3,
    burstState.stats)

  // --- 需求三：重建相册 / 重建世界 ---
  // 把同一 tick 中被删掉的上传从快照移除，保留最终列表
  await page.evaluate(`(() => {
    const { world, photos, burst } = window.__e2e
    window.__e2e.photos = photos.concat(burst.slice(0, 1))
    world.photos(window.__e2e.photos)
  })()`)
  await sleep(600)
  const finalList = await page.evaluate(`window.__e2e.world.galleryState()`)
  check('最终列表与相册快照一致', finalList.cards === 3, finalList.cards)
  await page.evaluate(`window.__e2e.world.rebuild()`)
  await sleep(900)
  const rebuilt = await page.evaluate(`window.__e2e.world.galleryState()`)
  check('重建相册后相框数 = 列表数', rebuilt.cards === 3, rebuilt.cards)
  check('重建相册后可命中目标 = 列表数', rebuilt.targets === 3, rebuilt.targets)
  check('重建相册后 root 子节点无残留', rebuilt.rootChildren === 3, rebuilt.rootChildren)
  check('重建相册后几何占用未累计', rebuilt.live.geometries === 15, rebuilt.live.geometries)
  check('重建相册后纹理全部加载', rebuilt.loadedTextures === 3, rebuilt.loadedTextures)

  await page.evaluate(`window.__e2e.world.setMode('float')`)
  await sleep(600)
  const floatState = await page.evaluate(`window.__e2e.world.galleryState()`)
  check('切换星光漂浮后相框完整', floatState.cards === 3, floatState.cards)

  await page.evaluate(`(async () => {
    const { createWorld } = await import('/src/scene.js')
    const { world, hand, photos, host, config } = window.__e2e
    world.dispose()
    // 旧世界的 canvas 应被移除
    window.__e2e.oldCanvasGone = !host.querySelector('canvas')
    const fresh = createWorld(host, { lite: true, config, hand, audio: { current: 0 }, onStatus() {}, photos })
    fresh.setMode('float')
    window.__e2e.world = fresh
  })()`)
  await sleep(900)
  check('旧世界销毁后 canvas 已移除', await page.evaluate(`window.__e2e.oldCanvasGone`))
  const newWorld = await page.evaluate(`window.__e2e.world.galleryState()`)
  check('重建世界后相框完整', newWorld.cards === 3, newWorld.cards)
  check('重建世界后可命中目标完整', newWorld.targets === 3, newWorld.targets)
  check('重建世界后无残留子节点', newWorld.rootChildren === 3, newWorld.rootChildren)

  await page.evaluate(`window.__e2e.world.dispose(); window.__e2e.host.remove()`)
  await sleep(300)

  check('页面无未捕获异常', page.errors.length === 0, page.errors.slice(0, 3))
  page.close()
}

main().catch(error => {
  console.error('E2E 执行失败：', error?.stack || error)
  failures++
}).finally(async () => {
  try { child.kill() } catch {}
  await sleep(400)
  try { rmSync(profile, { recursive: true, force: true }) } catch {}
  console.log(failures ? `\n${failures} 项失败` : '\n全部通过')
  process.exit(failures ? 1 : 0)
})
