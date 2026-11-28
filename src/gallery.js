import * as T from 'three'

const turn = Math.PI * 2

function roundedOutline(path, width, height, radius) {
  const x = width / 2, y = height / 2
  path.moveTo(-x + radius, -y)
  path.lineTo(x - radius, -y)
  path.quadraticCurveTo(x, -y, x, -y + radius)
  path.lineTo(x, y - radius)
  path.quadraticCurveTo(x, y, x - radius, y)
  path.lineTo(-x + radius, y)
  path.quadraticCurveTo(-x, y, -x, y - radius)
  path.lineTo(-x, -y + radius)
  path.quadraticCurveTo(-x, -y, -x + radius, -y)
  return path
}

function metalRing(width, height, opening, depth, bevel, z) {
  const shape = roundedOutline(new T.Shape(), width, height, .044)
  shape.holes.push(roundedOutline(new T.Path(), opening, opening, .024))
  const ring = new T.ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelSegments: 2,
    bevelSize: bevel, bevelThickness: bevel, curveSegments: 4,
  })
  ring.translate(0, 0, z)
  return ring
}

// 专供相框使用的反射环境：暖主光 + 冷补光 + 细长灯条，金属边缘才会有锐利高光。
// 返回的 render target 由相册持有，销毁时必须连同 texture 一起释放。
function frameEnvironment(renderer) {
  // 没有真实 WebGL 渲染器（如纯 Node 测试）时跳过反射环境，材质退化为无 envMap
  if (!renderer || !renderer.isWebGLRenderer) return { texture: null, dispose() {} }
  const pmrem = new T.PMREMGenerator(renderer)
  const studio = new T.Scene()
  studio.background = new T.Color('#0a111c')
  const panel = (width, height, position, color, power) => {
    const mesh = new T.Mesh(
      new T.PlaneGeometry(width, height),
      new T.MeshBasicMaterial({ color: new T.Color(color).multiplyScalar(power), side: T.DoubleSide })
    )
    mesh.position.set(...position)
    mesh.lookAt(0, 0, 0)
    studio.add(mesh)
  }
  panel(7.2, 3.4, [-4.6, 2.7, 5.4], '#fff2d8', 5.4)
  panel(4.4, 5.6, [5.1, .9, 4.4], '#cfe2ff', 2.1)
  panel(.62, 7.4, [-1.1, 3.4, -4.9], '#ffffff', 9)
  panel(.34, 6.2, [3.6, -1.4, -3.8], '#ffe4b4', 6.5)
  panel(6.4, 1.1, [0, -3.9, 2.7], '#ffd6a1', 2.8)
  const target = pmrem.fromScene(studio, .015)
  studio.traverse(object => {
    object.geometry?.dispose()
    object.material?.dispose()
  })
  pmrem.dispose()
  return {
    texture: target.texture,
    dispose() {
      // render target 释放 framebuffer 与附件纹理；再显式 dispose 纹理是幂等的，
      // 可覆盖「纹理未被 setRenderTarget 登记」的实现差异，确保显存不会残留。
      target.dispose()
      target.texture.dispose()
    },
  }
}

// 细密横向拉丝，让平面反射带一点真实金属的粗糙感
function brushedMetal() {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 512
  const context = canvas.getContext('2d')
  context.fillStyle = '#8f8f8f'
  context.fillRect(0, 0, 512, 512)
  for (let i = 0; i < 12000; i++) {
    const value = 95 + Math.floor(Math.random() * 110)
    context.fillStyle = `rgba(${value},${value},${value},.22)`
    context.fillRect(0, Math.random() * 512, 512, 1)
  }
  const texture = new T.CanvasTexture(canvas)
  texture.wrapS = texture.wrapT = T.RepeatWrapping
  texture.repeat.set(2, 2)
  return texture
}

// 相框的模板只保存“模板资源”；每张卡片通过 make() 拿到独立的几何与材质，
// 这样删除单张照片时可以把它的资源精确释放，而不会影响其它相框。
function metalFrame(envMap, brushed) {
  const rail = metalRing(1.34, 1.34, 1.182, .102, .025, -.052)
  const lip = metalRing(1.208, 1.208, 1.154, .020, .008, .054)
  const plate = new T.BoxGeometry(1.196, 1.196, .087)
  const artPlane = new T.PlaneGeometry(1.159, 1.159)
  const gold = new T.MeshPhysicalMaterial({
    color: '#e7bd82', metalness: 1, roughness: .33, roughnessMap: brushed,
    envMap, envMapIntensity: 3.1, clearcoat: .65, clearcoatRoughness: .07,
  })
  const polished = new T.MeshPhysicalMaterial({
    color: '#fff0c8', metalness: 1, roughness: .055, envMap, envMapIntensity: 4,
  })
  const backing = new T.MeshStandardMaterial({
    color: '#292e34', metalness: .92, roughness: .3, envMap, envMapIntensity: 1.7,
  })
  const sealPoints = []
  for(let arm = 0; arm < 6; arm++) {
    const angle = arm * turn / 6 + Math.PI / 2
    const x = Math.cos(angle), y = Math.sin(angle)
    sealPoints.push(0, 0, -.046, x * .135, y * .135, -.046)
    sealPoints.push(x * .086, y * .086, -.046, x * .114 - y * .036, y * .114 + x * .036, -.046)
    sealPoints.push(x * .086, y * .086, -.046, x * .114 + y * .036, y * .114 - x * .036, -.046)
  }
  const seal = new T.BufferGeometry()
  seal.setAttribute('position', new T.Float32BufferAttribute(sealPoints, 3))
  const engraving = new T.LineBasicMaterial({ color: '#ad9471', transparent: true, opacity: .75 })

  return {
    make() {
      // 每个相框独占几何与材质，删除时才能真正释放显存
      const cardRail = rail.clone()
      const cardLip = lip.clone()
      const cardPlate = plate.clone()
      const cardArtPlane = artPlane.clone()
      const cardSeal = seal.clone()
      const cardGold = gold.clone()
      const cardPolished = polished.clone()
      const cardBacking = backing.clone()
      const cardEngraving = engraving.clone()
      const cardArt = new T.MeshBasicMaterial({ color: '#b5ac95', toneMapped: false, fog: false })
      const pivot = new T.Group()
      const box = new T.Mesh(cardPlate, cardBacking)
      const art = new T.Mesh(cardArtPlane, cardArt)
      art.position.z = .053
      pivot.add(new T.Mesh(cardRail, cardGold), new T.Mesh(cardLip, cardPolished), box, new T.LineSegments(cardSeal, cardEngraving), art)
      return { pivot, box, art, geometries: [cardRail, cardLip, cardPlate, cardArtPlane, cardSeal], materials: [cardGold, cardPolished, cardBacking, cardEngraving, cardArt] }
    },
    dispose() {
      // 只释放模板资源；brushed 归模板所有，envMap 由环境持有者统一释放
      for (const resource of [rail, lip, plate, artPlane, seal, gold, polished, backing, engraving, brushed]) resource?.dispose()
    },
  }
}

function disposeObjectTree(object, stats) {
  object.traverse(node => {
    if (node.geometry) {
      node.geometry.dispose()
      stats.geometriesDisposed++
    }
    const material = node.material
    if (Array.isArray(material)) {
      for (const entry of material) if (entry) { entry.dispose(); stats.materialsDisposed++ }
    } else if (material) {
      material.dispose()
      stats.materialsDisposed++
    }
  })
}

export function makeGallery(reduce, renderer, dependencies = {}) {
  const root = new T.Group()
  const cards = new Map()
  const ray = new T.Raycaster()
  const pointer = new T.Vector2(), anchor = new T.Vector2()
  const releasePoint = new T.Vector2()
  const desired = new T.Vector3(), preview = new T.Vector3()
  const facing = new T.Quaternion(), desiredRotation = new T.Quaternion(), pitch = new T.Quaternion()
  const up = new T.Vector3(0, 1, 0)
  const maxAnisotropy = renderer?.capabilities?.getMaxAnisotropy?.() ?? 1
  const hasFrameModel = Boolean(dependencies.frameModel)
  const hasEnvironment = Boolean(dependencies.environment)
  const environment = hasFrameModel
    ? null
    : normalizeEnvironment(hasEnvironment ? dependencies.environment : frameEnvironment(renderer))
  // 环境贴图只在由本次相册懒创建时负责释放；外部注入的资源由注入方管理
  const ownsFrameModel = !hasFrameModel
  const ownsEnvironment = ownsFrameModel && !hasEnvironment
  const frameModel = dependencies.frameModel ?? metalFrame(environment.texture, brushedMetal())
  const loader = dependencies.loader ?? new T.TextureLoader()
  const loadTexture = dependencies.loadTexture ?? ((url, onLoad, onError) => loader.load(url, onLoad, undefined, onError))
  const results = []
  const stats = {
    cardsCreated: 0, cardsDestroyed: 0,
    texturesDisposed: 0, materialsDisposed: 0, geometriesDisposed: 0,
    staleLoadsDiscarded: 0,
  }
  let hitTargets = [], hovered = null, grabbed = null, tapped = null, selected = null
  let grabbedByHand = false, releasedPhoto = null, pinchLostAt = null
  let grabSuppressed = false
  let lastHitAt = 0
  let holdClock = 0
  let nextPosition = 0
  let disposed = false

  function normalizeEnvironment(value) {
    if (!value) return { texture: null, dispose() {} }
    if (value.isTexture) return { texture: value, dispose() {} }
    return value
  }

  function layoutFor(index) {
    const angle = index * 2.399963 + .53
    const radius = 8 + Math.floor(index / 8) % 3 * .47
    const home = new T.Vector3(Math.sin(angle) * radius, -3.67 + (index * 7 % 9) * .60, Math.cos(angle) * radius)
    return { angle, home }
  }

  function createCard(item, slot = nextPosition++) {
    const index = slot
    const { angle, home } = layoutFor(index)
    const group = new T.Group()
    group.position.copy(home)
    group.scale.setScalar(.87)
    group.userData.id = item.id
    const frame = frameModel.make()
    frame.box.userData.id = item.id
    frame.pivot.userData.id = item.id
    group.add(frame.pivot)
    root.add(group)
    const card = {
      ...frame, group, home, index, angle, id: item.id,
      url: item.url, flipTime: 1,
      texture: null, pending: false, token: 0, destroyed: false,
    }
    cards.set(item.id, card)
    stats.cardsCreated++
    loadCardTexture(card, item.url)
    return card
  }

  function isCurrent(card, id, token) {
    return !disposed && !card.destroyed && cards.get(id) === card && card.token === token
  }

  function loadCardTexture(card, url) {
    const token = ++card.token
    card.url = url
    if (!url) {
      // 没有可加载的地址时只保留灰色占位，避免向加载器发起无意义的请求
      card.pending = false
      return
    }
    card.pending = true
    loadTexture(url, texture => {
      if (!isCurrent(card, card.id, token)) {
        // 相框已被删除/替换：迟到的纹理不得挂到任何相框上，直接释放
        if (texture) {
          stats.staleLoadsDiscarded++
          texture.dispose()
          stats.texturesDisposed++
        }
        return
      }
      card.pending = false
      if (!texture) return
      if (card.texture && card.texture !== texture) {
        card.texture.dispose()
        stats.texturesDisposed++
      }
      texture.colorSpace = T.SRGBColorSpace
      texture.anisotropy = maxAnisotropy
      const image = texture.image
      const ratio = image && image.width && image.height ? image.width / image.height : 0
      if (ratio > 1) {
        texture.repeat.x = 1 / ratio
        texture.offset.x = (1 - texture.repeat.x) / 2
      } else if (ratio > 0 && ratio < 1) {
        texture.repeat.y = ratio
        texture.offset.y = (1 - ratio) / 2
      }
      card.texture = texture
      card.art.material.color.set('#ffffff')
      card.art.material.map = texture
      card.art.material.needsUpdate = true
    }, () => {
      if (!isCurrent(card, card.id, token)) return
      card.pending = false
      // 加载失败时保留灰色占位，等下一次 update/替换再重试
    })
  }

  function releaseCardTexture(card) {
    const material = card.art?.material
    if (material && material.map) material.map = null
    if (card.texture) {
      card.texture.dispose()
      stats.texturesDisposed++
      card.texture = null
    }
  }

  function destroyCard(card) {
    if (card.destroyed) return
    card.destroyed = true
    // 让所有在途加载失效；它们的回调会自行释放迟到的纹理
    card.token++
    card.pending = false
    cards.delete(card.id)
    root.remove(card.group)
    if (card.box) card.box.userData.id = null
    if (card.pivot) card.pivot.userData.id = null
    releaseCardTexture(card)
    disposeObjectTree(card.group, stats)
    card.group.clear()
    stats.cardsDestroyed++
  }

  function replaceCard(card, item) {
    // 同一 id 的照片内容被替换：旧相框连同资源一起移除，再在同一个布点按新内容重建
    const slot = card.index
    const home = card.home.clone()
    const angle = card.angle
    destroyCard(card)
    const fresh = createCard(item, slot)
    // 替换时保留原布点，避免相框跳动；nextPosition 不受影响
    fresh.home.copy(home)
    fresh.group.position.copy(home)
    fresh.group.scale.setScalar(.87)
    fresh.angle = angle
    return fresh
  }

  function reconcileInteractionState() {
    if (tapped !== null && !cards.has(tapped)) tapped = null
    if (hovered !== null && !cards.has(hovered)) hovered = null
    if (releasedPhoto !== null && !cards.has(releasedPhoto)) releasedPhoto = null
    if (selected !== null && !cards.has(selected)) selected = null
    if (grabbed !== null && !cards.has(grabbed)) {
      // 抓取中的照片被删除：立即解除抓取，并抑制同一次捏合再次抓取，
      // 避免手势持续期间“凭空”抓住另一张照片
      grabbed = null
      grabbedByHand = false
      pinchLostAt = null
      grabSuppressed = true
    }
  }

  function update(items) {
    if (disposed) return
    const list = Array.isArray(items) ? items : []
    const current = new Set()
    for (const item of list) {
      if (!item || item.id === undefined || item.id === null) continue
      if (current.has(item.id)) continue
      current.add(item.id)
      const card = cards.get(item.id)
      if (!card) {
        createCard(item)
      } else if (item.url !== card.url) {
        replaceCard(card, item)
      }
    }
    for (const card of [...cards.values()]) {
      if (!current.has(card.id)) destroyCard(card)
    }
    hitTargets = [...cards.values()].map(card => card.box)
    reconcileInteractionState()
  }

  function hitTest(camera, x, y) {
    if (disposed || !hitTargets.length) return null
    root.updateWorldMatrix(true, true)
    ray.setFromCamera(pointer.set(x, y), camera)
    results.length = 0
    ray.intersectObjects(hitTargets, false, results)
    const id = results[0]?.object?.userData?.id ?? null
    return id !== null && cards.has(id) ? id : null
  }

  function tap(camera, x, y) {
    if (disposed) return false
    const hit = hitTest(camera, x, y)
    tapped = hit && hit !== tapped ? hit : null
    return Boolean(hit)
  }

  function frame(camera, input, time, dt, orbitAngle) {
    if (disposed) return false
    // time 在“减少动效”模式下不推进，抓取宽限单独计时
    holdClock += dt
    if (!input.pinch) grabSuppressed = false
    if (grabbedByHand) {
      if (input.pinch) pinchLostAt = null
      else if (pinchLostAt === null) pinchLostAt = holdClock
    }
    // 手势识别偶尔会漏掉一帧捏合，短暂宽限内仍视为抓着照片
    const pinchGrace = grabbedByHand && pinchLostAt !== null && holdClock - pinchLostAt < .1
    const holding = grabbedByHand
      ? input.hand && (input.pinch || pinchGrace)
      : !input.hand && input.pinch
    if (grabbed && !holding) {
      if (grabbedByHand) {
        releasedPhoto = grabbed
        releasePoint.set(input.x, input.y)
        hovered = null
      }
      grabbed = null
      grabbedByHand = false
      pinchLostAt = null
    }
    // 照片可能在本帧之前被删除，任何引用都必须以 cards 为准
    if (grabbed && !cards.has(grabbed)) {
      grabbed = null
      grabbedByHand = false
      pinchLostAt = null
      grabSuppressed = true
    }
    if (releasedPhoto && !cards.has(releasedPhoto)) releasedPhoto = null
    const suppress = grabSuppressed && Boolean(input.pinch)
    const target = !grabbed && input.active && !suppress ? hitTest(camera, input.x, input.y) : null
    if (input.hand && releasedPhoto && (input.pinch || (input.active && target !== releasedPhoto && releasePoint.distanceToSquared(pointer) > .14**2))) {
      releasedPhoto = null
    }
    const canHover = input.active && !grabbed && !suppress && !(input.hand && releasedPhoto)
    const hit = canHover ? target : null
    if (!canHover) {
      hovered = null
    } else if (hit) {
      if (hit !== hovered) {
        hovered = hit
        anchor.copy(pointer)
      }
      lastHitAt = holdClock
    } else if (hovered) {
      // 手部光标有细微抖动，短暂丢失命中时保持悬停，避免照片刚碰到就回缩
      const nearAnchor = anchor.distanceTo(pointer) < .2
      if (!nearAnchor || holdClock - lastHitAt > .18) hovered = null
    }
    if (!hovered || !cards.has(hovered)) hovered = null
    if (input.pinch && hovered && !grabbed && !grabSuppressed && cards.has(hovered)) {
      grabbed = hovered
      grabbedByHand = Boolean(input.hand)
      pinchLostAt = null
    }
    const selection = [tapped, grabbed, hovered].find(id => id !== null && cards.has(id)) ?? null
    if (selection && selection !== selected && !reduce) cards.get(selection).flipTime = 0
    selected = selection

    root.getWorldQuaternion(facing).invert().multiply(camera.quaternion)
    if (selected) {
      preview.set(.10, -.14, -5.4).applyQuaternion(camera.quaternion).add(camera.position)
      root.worldToLocal(preview)
    }

    const movement = 1 - Math.exp(-dt * 5.6)
    const alignment = 1 - Math.exp(-dt * 9)
    for (const card of cards.values()) {
      const active = card.id === selected
      desired.copy(card.home)
      if (!reduce) desired.y += Math.sin(time * .92 + card.index * 1.3) * .16
      if (active) desired.copy(preview)
      const tilt = active ? 0 : Math.sin(orbitAngle + card.angle) * .36
      desiredRotation.copy(facing).multiply(pitch.setFromAxisAngle(up, tilt))
      card.group.position.lerp(desired, movement)
      card.group.quaternion.slerp(desiredRotation, alignment)
      card.group.scale.setScalar(T.MathUtils.damp(card.group.scale.x, active ? 1.3 : .87, 5.6, dt))

      if (card.flipTime < 1) {
        card.flipTime = Math.min(1, card.flipTime + dt / .76)
        const eased = T.MathUtils.smoothstep(card.flipTime, 0, 1)
        card.pivot.rotation.y = eased < 1 ? eased * turn : 0
      }
    }
    return Boolean(selected)
  }

  function inspect() {
    return {
      disposed,
      cards: cards.size,
      targets: hitTargets.length,
      loadedTextures: [...cards.values()].filter(card => Boolean(card.texture)).length,
      pendingLoads: [...cards.values()].filter(card => card.pending).length,
      ids: [...cards.keys()],
      positions: [...cards.values()].map(card => ({ id: card.id, index: card.index, home: card.home.toArray() })),
      urls: [...cards.values()].map(card => ({ id: card.id, url: card.url })),
      rootChildren: root.children.length,
      hitTargetIds: hitTargets.map(target => target.userData.id),
      hovered, grabbed, tapped, selected,
      grabSuppressed,
      stats: { ...stats },
      // 当前相册实例持有的“活资源”清单，便于验证显存占用是否与列表一致
      live: {
        textures: [...cards.values()].filter(card => Boolean(card.texture)).length,
        materials: [...cards.values()].reduce((sum, card) => sum + card.materials.length, 0),
        geometries: [...cards.values()].reduce((sum, card) => sum + card.geometries.length, 0),
      },
    }
  }

  return {
    root, update, frame, tap, hitTest, inspect,
    dispose() {
      if (disposed) return
      disposed = true
      for (const card of [...cards.values()]) destroyCard(card)
      hitTargets = []
      hovered = grabbed = tapped = selected = releasedPhoto = null
      grabbedByHand = false
      pinchLostAt = null
      if (ownsFrameModel) frameModel.dispose()
      if (ownsEnvironment) environment.dispose()
    },
  }
}
