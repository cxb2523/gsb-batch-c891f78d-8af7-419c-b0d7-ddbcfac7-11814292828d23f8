import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ShaderSpec } from '../editor/types'
import { defaultShaderSpec } from './defs'

/**
 * The shared renderer runs against a real WebGL context in the browser, so these tests
 * drive it with a small fake DOM + GL stub. That lets us assert exactly what the shared
 * drawing buffer and viewport are during an export, and what the live loop does around it.
 */

interface DrawRecord {
  w: number
  h: number
  bufferW: number
  bufferH: number
  time: number
  pixelRatio: number
  colors: number[][]
}

interface ViewportRecord {
  x: number
  y: number
  w: number
  h: number
}

const env = {
  glEnabled: true,
  lost: false,
  gl: null as any,
  glCanvas: null as any,
  draws: [] as DrawRecord[],
  viewports: [] as ViewportRecord[],
  raf: new Map<number, FrameRequestCallback>(),
  rafQueue: [] as number[],
  rafSeq: 0,
  listeners: new Map<string, ((e: any) => void)[]>(),
  /** runs when the (fake) GL draws, so a test can interleave work mid-export */
  onDraw: null as null | (() => void),
  canvases: [] as any[],
}

function make2D(owner: any) {
  const ctx: any = {
    fillStyle: '',
    fills: [] as { style: string; x: number; y: number; w: number; h: number }[],
    images: [] as any[][],
    fillRect(x: number, y: number, w: number, h: number) {
      ctx.fills.push({ style: ctx.fillStyle, x, y, w, h })
    },
    drawImage(...args: any[]) {
      ctx.images.push(args)
    },
  }
  owner.ctx2d = ctx
  return ctx
}

function makeCanvas(): any {
  const c: any = {
    width: 1,
    height: 1,
    clientWidth: 0,
    clientHeight: 0,
    style: {},
    isConnected: true,
    tagName: 'CANVAS',
    getBoundingClientRect() {
      return { left: 0, top: 0, right: c.clientWidth, bottom: c.clientHeight, width: c.clientWidth, height: c.clientHeight }
    },
    addEventListener(type: string, cb: (e: any) => void) {
      const list = env.listeners.get(type) ?? []
      list.push(cb)
      env.listeners.set(type, list)
    },
    removeEventListener() {},
    getContext(type: string) {
      if (type === 'webgl' || type === 'experimental-webgl') {
        if (!env.glEnabled) return null
        if (type === 'webgl') env.glCanvas = c
        return env.gl
      }
      if (type === '2d') return c.ctx2d ?? make2D(c)
      return null
    },
    toDataURL: () => 'data:image/png;base64,TEST',
  }
  env.canvases.push(c)
  return c
}

function makeGL() {
  const uniforms = new Map<string, number | number[]>()
  const gl: any = {
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    COMPILE_STATUS: 3,
    LINK_STATUS: 4,
    ARRAY_BUFFER: 5,
    STATIC_DRAW: 6,
    DEPTH_TEST: 7,
    BLEND: 8,
    FLOAT: 9,
    TRIANGLES: 10,
    MAX_VIEWPORT_DIMS: 11,
    createShader: () => ({}),
    shaderSource() {},
    compileShader() {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader() {},
    createProgram: () => ({ id: 1 }),
    attachShader() {},
    bindAttribLocation() {},
    linkProgram() {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    deleteProgram() {},
    getUniformLocation: (_program: unknown, name: string) => ({ name }),
    createBuffer: () => ({}),
    bindBuffer() {},
    bufferData() {},
    disable() {},
    useProgram() {},
    enableVertexAttribArray() {},
    vertexAttribPointer() {},
    uniform1f(loc: any, v: number) {
      if (loc) uniforms.set(loc.name, v)
    },
    uniform2f(loc: any, a: number, b: number) {
      if (loc) uniforms.set(loc.name, [a, b])
    },
    uniform3fv(loc: any, v: ArrayLike<number>) {
      if (loc) uniforms.set(loc.name, Array.from(v))
    },
    viewport(x: number, y: number, w: number, h: number) {
      env.viewports.push({ x, y, w, h })
    },
    drawArrays() {
      const res = uniforms.get('u_resolution') as number[] | undefined
      const colors: number[][] = []
      for (let i = 0; i < 4; i++) colors.push((uniforms.get(`u_c${i}`) as number[]) ?? [])
      env.draws.push({
        w: res?.[0] ?? 0,
        h: res?.[1] ?? 0,
        bufferW: env.glCanvas?.width ?? 0,
        bufferH: env.glCanvas?.height ?? 0,
        time: Number(uniforms.get('u_time') ?? 0),
        pixelRatio: Number(uniforms.get('u_pixelRatio') ?? 1),
        colors,
      })
      env.onDraw?.()
    },
    getParameter: () => new Int32Array([16384, 16384]),
    isContextLost: () => env.lost,
  }
  return gl
}

function flushFrame(now: number) {
  const ids = env.rafQueue.splice(0)
  for (const id of ids) {
    const cb = env.raf.get(id)
    env.raf.delete(id)
    cb?.(now)
  }
}

/** Fires a WebGL context event the renderer listens for (loss/restore). */
function emitContextEvent(type: 'webglcontextlost' | 'webglcontextrestored') {
  for (const cb of env.listeners.get(type) ?? []) cb({ preventDefault() {} })
}

/** A spec with the given colour and speed over the aurora defaults. */
function spec(over: { color1?: string; speed?: number } = {}): ShaderSpec {
  const base = defaultShaderSpec('aurora')
  return { ...base, speed: over.speed ?? base.speed, params: { ...base.params, ...(over.color1 ? { color1: over.color1 } : {}) } }
}

/** A 2D canvas the renderer can measure as `w`×`h` (dpr 1, no zoom). */
function layerCanvas(w: number, h: number): any {
  const c = makeCanvas()
  c.clientWidth = w
  c.clientHeight = h
  return c
}

async function freshRenderer() {
  vi.resetModules()
  return import('./renderer')
}

/** Calls renderShaderToDataURL and returns the output canvas it created plus the URL. */
function exportPNG(mod: typeof import('./renderer'), s: ShaderSpec, w: number, h: number, time = 0) {
  const mark = env.canvases.length
  const url = mod.renderShaderToDataURL(s, w, h, time)
  return { url, out: env.canvases[mark] as any }
}

type G = Record<string, any>

beforeEach(() => {
  env.glEnabled = true
  env.lost = false
  env.gl = makeGL()
  env.glCanvas = null
  env.draws = []
  env.viewports = []
  env.raf.clear()
  env.rafQueue = []
  env.rafSeq = 0
  env.listeners.clear()
  env.onDraw = null
  env.canvases = []

  const g = globalThis as G
  g.document = {
    hidden: false,
    createElement: () => makeCanvas(),
    addEventListener() {},
    removeEventListener() {},
  }
  g.window = { devicePixelRatio: 1 }
  g.requestAnimationFrame = (cb: FrameRequestCallback) => {
    const id = ++env.rafSeq
    env.raf.set(id, cb)
    env.rafQueue.push(id)
    return id
  }
  g.cancelAnimationFrame = (id: number) => {
    env.raf.delete(id)
  }
})

afterAll(() => {
  const g = globalThis as G
  delete g.document
  delete g.window
  delete g.requestAnimationFrame
  delete g.cancelAnimationFrame
})

describe('shader export isolation', () => {
  it('renders an animated layer, then exports at the requested size and time only', async () => {
    const mod = await freshRenderer()
    const canvas = layerCanvas(200, 100)
    mod.registerShaderCanvas(canvas, spec({ color1: '#00ff00', speed: 1 }))

    flushFrame(1000)
    flushFrame(1016)
    const liveTime = env.draws[env.draws.length - 1].time
    expect(env.draws.at(-1)).toMatchObject({ w: 200, h: 100, bufferW: 200, bufferH: 100 })
    expect(liveTime).toBeGreaterThan(0)

    const layerImages = canvas.ctx2d.images.length
    const { out, url } = exportPNG(mod, spec({ color1: '#ff0000', speed: 1 }), 800, 600, 2.5)

    expect(url).toBe('data:image/png;base64,TEST')
    expect(out.width).toBe(800)
    expect(out.height).toBe(600)

    // The export draw reflects only the spec, size and time passed in — never the live layer's state.
    const draw = env.draws.at(-1)!
    expect(draw).toMatchObject({ w: 800, h: 600, bufferW: 800, bufferH: 600, time: 2.5, pixelRatio: 1 })
    expect(draw.colors[0]).toEqual([1, 0, 0])
    // It blits from the top-left of a buffer that is exactly the export size.
    expect(out.ctx2d.images.at(-1)).toEqual([env.glCanvas, 0, 0, 800, 600, 0, 0, 800, 600])
    // ...and never touches the layer's own canvas.
    expect(canvas.ctx2d.images.length).toBe(layerImages)
  })

  it('restores the shared buffer after a huge export so the next live frame is unchanged', async () => {
    const mod = await freshRenderer()
    const canvas = layerCanvas(300, 200)
    mod.registerShaderCanvas(canvas, spec({ speed: 1 }))

    flushFrame(1000)
    expect(env.glCanvas.width).toBe(300)
    expect(env.glCanvas.height).toBe(200)
    const layerTime = env.draws.at(-1)!.time

    // 5000×5000 is capped to EXPORT_MAX_SIDE for the GL pass, then scaled into the output.
    const { out } = exportPNG(mod, spec(), 5000, 5000, 9)
    expect(out.width).toBe(5000)
    expect(out.height).toBe(5000)
    expect(env.draws.at(-1)).toMatchObject({ w: 4096, h: 4096, bufferW: 4096, bufferH: 4096 })
    // The export put the drawing buffer and viewport back exactly as they were.
    expect(env.glCanvas.width).toBe(300)
    expect(env.glCanvas.height).toBe(200)
    expect(env.viewports.at(-1)).toEqual({ x: 0, y: 0, w: 300, h: 200 })

    // Next live frame renders at the original size, continuing its own clock (not the export's).
    flushFrame(1032)
    const draw = env.draws.at(-1)!
    expect(draw).toMatchObject({ w: 300, h: 200, bufferW: 300, bufferH: 200 })
    expect(draw.time).toBeGreaterThan(layerTime)
    expect(draw.time).not.toBe(9)
    expect(canvas.width).toBe(300)
    expect(canvas.height).toBe(200)
    expect(canvas.ctx2d.images.at(-1)).toEqual([env.glCanvas, 0, 0, 300, 200, 0, 0, 300, 200])
  })

  it('keeps consecutive exports of different sizes independent', async () => {
    const mod = await freshRenderer()
    // No live layers: the shared buffer starts at 1×1 and must not grow between exports.
    const sizes: [number, number][] = [
      [120, 80],
      [640, 480],
      [2000, 1000],
    ]
    for (const [w, h] of sizes) {
      const { out } = exportPNG(mod, spec({ color1: '#ff0000' }), w, h, 1)
      expect(out.width).toBe(w)
      expect(out.height).toBe(h)
      const draw = env.draws.at(-1)!
      expect(draw).toMatchObject({ w, h, bufferW: w, bufferH: h, time: 1 })
      expect(out.ctx2d.images.at(-1)).toEqual([env.glCanvas, 0, 0, w, h, 0, 0, w, h])
      // Each export restores the pre-export buffer, so the next one starts clean.
      expect(env.glCanvas.width).toBe(1)
      expect(env.glCanvas.height).toBe(1)
    }
  })

  it('does not let a live frame that fires mid-export touch the shared GL state', async () => {
    const mod = await freshRenderer()
    const canvas = layerCanvas(200, 100)
    mod.registerShaderCanvas(canvas, spec({ speed: 1 }))

    flushFrame(1000) // renders the layer and queues the next animated frame
    expect(env.rafQueue.length).toBe(1)
    const drawsBefore = env.draws.length

    // Simulate the worst case: a queued animation frame runs while the export is drawing.
    env.onDraw = () => {
      env.onDraw = null
      flushFrame(1016)
    }
    exportPNG(mod, spec(), 800, 600, 3)

    // Only the export's draw reached the context; the deferred frame drew nothing.
    expect(env.draws.length).toBe(drawsBefore + 1)
    expect(env.draws.at(-1)).toMatchObject({ w: 800, h: 600, bufferW: 800, bufferH: 600, time: 3 })
    // It also didn't resize or corrupt the export buffer, and rescheduled itself.
    expect(env.glCanvas.width).toBe(200)
    expect(env.glCanvas.height).toBe(100)

    // The deferred frame runs on the next tick, against the restored state.
    flushFrame(1050)
    expect(env.draws.at(-1)).toMatchObject({ w: 200, h: 100, bufferW: 200, bufferH: 100 })
  })

  it('falls back to a flat fill of the first colour without WebGL', async () => {
    env.glEnabled = false
    const mod = await freshRenderer()
    const { out, url } = exportPNG(mod, spec({ color1: '#ff0000' }), 10, 20, 4)

    expect(url).toBe('data:image/png;base64,TEST')
    expect(out.width).toBe(10)
    expect(out.height).toBe(20)
    expect(out.ctx2d.fills).toEqual([{ style: 'rgb(255, 0, 0)', x: 0, y: 0, w: 10, h: 20 }])
    expect(env.draws).toHaveLength(0)
  })

  it('survives a lost context (flat fill) and renders again once it is restored', async () => {
    const mod = await freshRenderer()
    const canvas = layerCanvas(200, 100)
    mod.registerShaderCanvas(canvas, spec({ speed: 1 }))
    flushFrame(1000)
    expect(env.draws).toHaveLength(1)

    env.lost = true
    emitContextEvent('webglcontextlost')
    // While lost, an export returns the flat fallback instead of throwing.
    const { out } = exportPNG(mod, spec({ color1: '#00ff00' }), 40, 30, 0)
    expect(out.ctx2d.fills).toEqual([{ style: 'rgb(0, 255, 0)', x: 0, y: 0, w: 40, h: 30 }])
    expect(env.draws).toHaveLength(1)

    env.lost = false
    emitContextEvent('webglcontextrestored')
    flushFrame(1016)
    expect(env.draws).toHaveLength(2)
    expect(env.draws.at(-1)).toMatchObject({ w: 200, h: 100 })
  })

  it('keeps exporting after all layers are destroyed, and new layers still render', async () => {
    const mod = await freshRenderer()
    const first = layerCanvas(200, 100)
    const handle = mod.registerShaderCanvas(first, spec({ speed: 1 }))
    flushFrame(1000)
    handle.destroy()

    const { out } = exportPNG(mod, spec(), 64, 64, 0)
    expect(out.width).toBe(64)
    expect(out.height).toBe(64)
    expect(env.draws.at(-1)).toMatchObject({ w: 64, h: 64, bufferW: 64, bufferH: 64 })

    const second = layerCanvas(100, 50)
    mod.registerShaderCanvas(second, spec({ speed: 1 }))
    flushFrame(1016)
    // The shared buffer is grow-only for live layers, so it stays at the larger size...
    expect(env.draws.at(-1)).toMatchObject({ w: 100, h: 50 })
    // ...and the layer blits the bottom-left 100×50 region of it.
    expect(second.ctx2d.images.at(-1)).toEqual([env.glCanvas, 0, env.glCanvas.height - 50, 100, 50, 0, 0, 100, 50])
  })
})
