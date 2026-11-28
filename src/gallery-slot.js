// 相册槽位：持有一份“相册列表”快照，并管理底层相册实例的创建/销毁/重建。
//
// 场景每次重建相册时，旧实例先整体释放，再按快照重建全部相框；这样即使世界被
// 销毁重建（或某次刷新失败），相框内容也不会丢失或残留。该模块不依赖 WebGL/DOM，
// 便于在 Node 中直接验证重建语义。
export function createGallerySlot({ create, attach, detach, onRebuild } = {}) {
  if (typeof create !== 'function') throw new TypeError('createGallerySlot requires a create() factory')
  let gallery = null
  let photos = []
  let disposed = false

  function mount() {
    const instance = create()
    attach?.(instance.root)
    return instance
  }

  function update(items) {
    photos = Array.isArray(items) ? items.slice() : []
    if (!disposed && gallery) gallery.update(photos)
    return gallery
  }

  gallery = mount()

  return {
    get current() { return gallery },
    get photos() { return photos.slice() },
    get disposed() { return disposed },
    update,
    // 显式重建：新实例先挂载，再释放旧实例，最后按快照重建全部相框
    rebuild() {
      if (disposed) return gallery
      const previous = gallery
      gallery = mount()
      if (previous) {
        detach?.(previous.root)
        previous.dispose()
      }
      gallery.update(photos)
      onRebuild?.(gallery)
      return gallery
    },
    frame(...args) { return gallery ? gallery.frame(...args) : false },
    tap(...args) { return gallery ? gallery.tap(...args) : false },
    hitTest(...args) { return gallery ? gallery.hitTest(...args) : null },
    inspect() { return gallery ? gallery.inspect() : null },
    dispose() {
      if (disposed) return
      disposed = true
      const previous = gallery
      gallery = null
      if (previous) {
        detach?.(previous.root)
        previous.dispose()
      }
      photos = []
    },
  }
}
