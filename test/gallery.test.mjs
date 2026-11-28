import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { makeGallery } from '../src/gallery.js'
import { createGallerySlot } from '../src/gallery-slot.js'

// ---- 测试用相机：把相机放到相框正前方，视线中心恰好命中相框 ----
function cameraFor(home) {
  const camera = new T.PerspectiveCamera(40, 1, .3, 150)
  camera.position.set(home[0], home[1], home[2] + 8)
  camera.lookAt(home[0], home[1], home[2])
  camera.updateMatrixWorld(true)
  return camera
}

// ---- 可控的纹理加载器：手动决定什么时候“加载完成”，用于制造并发/过期场景 ----
function controlledLoader() {
  const queue = []
  return {
    queue,
    load(url, onLoad, onError) {
      queue.push({ url, onLoad, onError })
    },
    resolve(index, texture) {
      const entry = queue[index]
      assert.ok(entry, `no pending load at index ${index}`)
      entry.onLoad(texture)
    },
    resolveUrl(url, texture) {
      const index = queue.findIndex(entry => entry.url === url)
      assert.notEqual(index, -1, `no pending load for ${url}`)
      queue[index].onLoad(texture)
    },
    failUrl(url, error = new Error('load failed')) {
      const index = queue.findIndex(entry => entry.url === url)
      assert.notEqual(index, -1, `no pending load for ${url}`)
      queue[index].onError(error)
    },
    pending(url) {
      return queue.filter(entry => entry.url === url).length
    },
  }
}

function trackedTexture(width = 2, height = 1) {
  const texture = new T.Texture()
  texture.image = { width, height }
  texture.userData.disposed = false
  const original = texture.dispose.bind(texture)
  texture.dispose = () => {
    if (!texture.userData.disposed) texture.userData.disposed = true
    original()
  }
  return texture
}

function galleryWithLoader(loader, overrides = {}) {
  return makeGallery(true, null, {
    loadTexture: (url, onLoad, onError) => loader.load(url, onLoad, onError),
    ...overrides,
  })
}

const photos = ids => ids.map(id => ({ id, url: `blob:${id}` }))

test('删除照片：相框移出场景，纹理/材质/几何释放，且不再命中', () => {
  const loader = controlledLoader()
  const gallery = galleryWithLoader(loader)
  gallery.update(photos(['a', 'b']))

  const texA = trackedTexture()
  const texB = trackedTexture()
  loader.resolveUrl('blob:a', texA)
  loader.resolveUrl('blob:b', texB)

  let state = gallery.inspect()
  assert.equal(state.cards, 2)
  assert.equal(state.targets, 2)
  assert.equal(state.loadedTextures, 2)

  const homeA = state.positions.find(entry => entry.id === 'a').home
  const camera = cameraFor(homeA)
  assert.equal(gallery.hitTest(camera, 0, 0), 'a', '删除前应能命中 a')

  const before = state.stats
  gallery.update(photos(['b']))

  state = gallery.inspect()
  assert.deepEqual(state.ids, ['b'])
  assert.equal(state.cards, 1)
  assert.equal(state.targets, 1)
  assert.equal(state.loadedTextures, 1)
  assert.equal(texA.userData.disposed, true, '被删照片的纹理必须释放')
  assert.equal(texB.userData.disposed, false, '其它照片的纹理不能被误释放')
  assert.ok(state.stats.cardsDestroyed > before.cardsDestroyed)
  assert.ok(state.stats.texturesDisposed > before.texturesDisposed)
  assert.ok(state.stats.materialsDisposed > before.materialsDisposed, '相框材质必须释放')
  assert.ok(state.stats.geometriesDisposed > before.geometriesDisposed, '相框几何必须释放')
  assert.equal(gallery.hitTest(camera, 0, 0), null, '删除后不得再命中该照片')
  assert.equal(gallery.tap(camera, 0, 0), false)
  gallery.dispose()
})

test('删除与新增在快速连续调用中保持列表一致', () => {
  const loader = controlledLoader()
  const gallery = galleryWithLoader(loader)
  gallery.update(photos(['a', 'b', 'c']))
  // 模拟快速操作：删 b、加 d、删 a，全部在纹理返回前完成
  gallery.update(photos(['a', 'c', 'd']))
  gallery.update(photos(['c', 'd']))
  gallery.update(photos(['c', 'd', 'e']))
  const state = gallery.inspect()
  assert.deepEqual(state.ids, ['c', 'd', 'e'])
  assert.equal(state.targets, 3)
  // 期间产生的过期加载完成后都不得挂到任何相框
  const stale = trackedTexture()
  loader.resolve(0, stale)
  assert.equal(stale.userData.disposed, true, '过期纹理必须释放而不是挂载')
  assert.ok(gallery.inspect().stats.staleLoadsDiscarded >= 1)
  gallery.dispose()
})

test('异步纹理迟到：相框已删除/替换时不得挂载，也不泄漏', () => {
  const loader = controlledLoader()
  const gallery = galleryWithLoader(loader)
  gallery.update([{ id: 'p', url: 'blob:p1' }])
  // 同一 id 替换为新内容（例如重新上传/替换照片）→ 旧相框销毁，旧加载作废
  gallery.update([{ id: 'p', url: 'blob:p2' }])

  const stale = trackedTexture()
  loader.resolveUrl('blob:p1', stale)
  assert.equal(stale.userData.disposed, true)

  const fresh = trackedTexture()
  loader.resolveUrl('blob:p2', fresh)
  const state = gallery.inspect()
  assert.equal(state.loadedTextures, 1)
  assert.equal(fresh.userData.disposed, false)
  assert.equal(state.stats.staleLoadsDiscarded, 1)
  assert.equal(state.stats.texturesDisposed, 1)
  gallery.dispose()
})

test('替换同一 id：保留布点，旧资源释放，新纹理生效', () => {
  const loader = controlledLoader()
  const gallery = galleryWithLoader(loader)
  gallery.update([{ id: 'p', url: 'blob:old' }])
  const homeBefore = gallery.inspect().positions[0].home
  const oldTexture = trackedTexture()
  loader.resolveUrl('blob:old', oldTexture)

  gallery.update([{ id: 'p', url: 'blob:new' }])
  assert.equal(oldTexture.userData.disposed, true)
  const state = gallery.inspect()
  assert.equal(state.cards, 1)
  assert.deepEqual(state.positions[0].home, homeBefore, '替换不应移动相框')

  const newTexture = trackedTexture(1, 2)
  loader.resolveUrl('blob:new', newTexture)
  assert.equal(newTexture.userData.disposed, false)
  assert.equal(gallery.inspect().loadedTextures, 1)
  // 非正方形纹理应保持等比裁切（沿用原行为）
  assert.equal(newTexture.repeat.y, .5)
  assert.equal(newTexture.offset.y, .25)
  gallery.dispose()
})

test('手势抓取中的照片被删除后，抓取状态自动解除且不报错', () => {
  const loader = controlledLoader()
  const gallery = galleryWithLoader(loader)
  gallery.update(photos(['a', 'b']))
  const homeA = gallery.inspect().positions.find(entry => entry.id === 'a').home
  const camera = cameraFor(homeA)
  const input = { x: 0, y: 0, active: true, pinch: false, hand: true }

  gallery.frame(camera, input, .1, .016, 0)
  assert.equal(gallery.inspect().hovered, 'a')
  input.pinch = true
  gallery.frame(camera, input, .2, .016, 0)
  assert.equal(gallery.inspect().grabbed, 'a')

  // 抓取期间删除该照片
  gallery.update(photos(['b']))
  let state = gallery.inspect()
  assert.equal(state.grabbed, null, '抓取状态必须解除')
  assert.equal(state.selected, null)
  assert.equal(state.hovered, null)
  assert.equal(state.grabSuppressed, true, '同一次捏合不应立刻抓住其它照片')

  // 继续捏合并渲染若干帧：不得抛错，也不得凭空抓起 b
  assert.doesNotThrow(() => {
    for (let frame = 0; frame < 10; frame++) gallery.frame(camera, input, .3 + frame * .016, .016, 0)
  })
  assert.equal(gallery.inspect().grabbed, null)
  assert.equal(gallery.inspect().selected, null)

  // 松开后再捏合，可以正常抓取其它照片
  input.pinch = false
  gallery.frame(camera, input, .6, .016, 0)
  assert.equal(gallery.inspect().grabSuppressed, false)
  gallery.dispose()
})

test('同一 id 删除后立即重新添加：旧加载作废，新纹理只挂到新相框', () => {
  const loader = controlledLoader()
  const gallery = galleryWithLoader(loader)
  gallery.update([{ id: 'p', url: 'blob:first' }])
  const firstCardRoot = gallery.root.children[0]
  gallery.update([])
  assert.equal(gallery.inspect().cards, 0)
  gallery.update([{ id: 'p', url: 'blob:second' }])
  assert.equal(gallery.inspect().cards, 1)
  assert.notEqual(gallery.root.children[0], firstCardRoot, '重新添加必须创建新相框')

  const stale = trackedTexture()
  loader.resolveUrl('blob:first', stale)
  assert.equal(stale.userData.disposed, true, '旧相框的迟到纹理不得挂到新相框')
  assert.equal(gallery.inspect().loadedTextures, 0)

  const fresh = trackedTexture()
  loader.resolveUrl('blob:second', fresh)
  assert.equal(fresh.userData.disposed, false)
  assert.equal(gallery.inspect().loadedTextures, 1)
  gallery.dispose()
})

test('悬停中的照片被删除后，悬停状态同步清除', () => {
  const loader = controlledLoader()
  const gallery = galleryWithLoader(loader)
  gallery.update(photos(['a', 'b']))
  const homeA = gallery.inspect().positions.find(entry => entry.id === 'a').home
  const camera = cameraFor(homeA)
  const input = { x: 0, y: 0, active: true, pinch: false, hand: true }
  gallery.frame(camera, input, .1, .016, 0)
  assert.equal(gallery.inspect().hovered, 'a')

  gallery.update(photos(['b']))
  assert.equal(gallery.inspect().hovered, null)
  assert.equal(gallery.inspect().selected, null)
  gallery.dispose()
})

test('销毁幂等，且延迟加载在销毁后仍被释放', () => {
  const loader = controlledLoader()
  const gallery = galleryWithLoader(loader)
  gallery.update(photos(['a', 'b']))
  gallery.dispose()
  assert.equal(gallery.inspect().disposed, true)
  const late = trackedTexture()
  loader.resolve(0, late)
  assert.equal(late.userData.disposed, true)
  assert.doesNotThrow(() => gallery.dispose())
  assert.equal(gallery.update(photos(['c'])), undefined)
})

test('重建相册：旧实例整体释放，新实例按快照重建全部相框', () => {
  const loader = controlledLoader()
  const detached = []
  const slot = createGallerySlot({
    create: () => galleryWithLoader(loader),
    detach: root => detached.push(root),
  })
  slot.update(photos(['a', 'b', 'c']))
  const first = slot.current
  const firstRoot = first.root
  assert.equal(slot.inspect().cards, 3)

  const rebuilt = slot.rebuild()
  assert.notEqual(rebuilt, first)
  assert.equal(first.inspect().disposed, true, '旧相册必须释放')
  assert.deepEqual(detached, [firstRoot], '旧相册根节点必须从场景摘下')
  assert.deepEqual(slot.inspect().ids, ['a', 'b', 'c'], '重建后照片不能丢失')
  assert.equal(slot.inspect().cards, 3)
  assert.equal(slot.inspect().targets, 3, '重建后可抓取目标必须齐全')

  // 重建后新相框仍可正常命中
  const home = slot.inspect().positions.find(entry => entry.id === 'b').home
  const camera = cameraFor(home)
  assert.equal(slot.hitTest(camera, 0, 0), 'b')

  slot.dispose()
  assert.equal(slot.disposed, true)
  assert.equal(slot.current, null)
})

test('重建后新的异步加载正常挂载，旧实例的迟到纹理被丢弃', () => {
  const loader = controlledLoader()
  const slot = createGallerySlot({ create: () => galleryWithLoader(loader) })
  slot.update(photos(['a', 'b']))
  const oldGallery = slot.current
  const oldStale = trackedTexture()

  slot.rebuild()
  assert.notEqual(slot.current, oldGallery)
  // 旧实例的加载此刻才返回
  const oldQueueEntry = loader.queue.find(entry => entry.url === 'blob:a' && entry.onLoad)
  assert.ok(oldQueueEntry)
  oldQueueEntry.onLoad(oldStale)
  assert.equal(oldStale.userData.disposed, true, '旧实例迟到的纹理不能泄漏')

  // 新实例的加载正常挂载到新相框
  const fresh = trackedTexture()
  const freshEntry = loader.queue.filter(entry => entry.url === 'blob:a').at(-1)
  freshEntry.onLoad(fresh)
  assert.equal(fresh.userData.disposed, false)
  assert.equal(slot.inspect().loadedTextures, 1)
  slot.dispose()
})

test('活跃资源计数随列表增减，重建不会累加', () => {
  const loader = controlledLoader()
  const slot = createGallerySlot({ create: () => galleryWithLoader(loader) })
  const baseline = slot.inspect().live
  assert.deepEqual(baseline, { textures: 0, materials: 0, geometries: 0 })

  slot.update(photos(['a', 'b', 'c']))
  const three = slot.inspect().live
  assert.equal(three.geometries, baseline.geometries + 15, '每张相框持有 5 份几何')
  assert.equal(three.materials, baseline.materials + 15, '每张相框持有 5 份材质')

  slot.update(photos(['a']))
  const one = slot.inspect().live
  assert.equal(one.geometries, baseline.geometries + 5)
  assert.equal(one.materials, baseline.materials + 5)

  // 反复重建不应让活跃资源累计
  slot.rebuild()
  slot.rebuild()
  const rebuilt = slot.inspect().live
  assert.equal(rebuilt.geometries, baseline.geometries + 5)
  assert.equal(rebuilt.materials, baseline.materials + 5)
  assert.deepEqual(slot.inspect().ids, ['a'])
  slot.dispose()
  assert.equal(slot.inspect(), null)
})
