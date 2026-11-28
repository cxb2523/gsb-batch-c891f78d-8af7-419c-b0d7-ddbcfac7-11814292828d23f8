// 快照插值：把服务端送来的实体位置缓冲渲染成"延迟 110ms 的平滑位置"。
// 联机时的玩家鸡、探针鸡、网站鸡、大白鹅、看门狗都走这里，保证两边的动作看起来一样、且不抖。
//
// 采样有三条规矩（2026-11-29）：
//   ① 缓冲不足两帧时不插值、也不瞬移 —— 保持上一帧渲染位置，等攒够数据再动；
//   ② 目标时刻落在缓冲区间之外（还没攒够 / 服务端断流）同样保持上一帧渲染位置；
//   ③ 采样结果记在缓冲数组的 `_last` 上，每个实体各自一份，重连/回收时用 resetBuf() 一起清掉。

export const REMOTE_DELAY = 110;          // 渲染在 110ms 之前（够抵消一个快照往返的抖动）——全项目唯一一处定义
export const STALE_MS = 3000;             // 超过这么久没收到新快照 → 判定失联，调用方回收模型与缓冲

/**
 * 新建一个带状态标记的快照缓冲。
 * ⚠ 别用裸 `[]`：sample() 要靠 `_last` 记住上一帧渲染位置，靠 `_lastAt` 判断失联。
 * @param {number} [now] 创建时刻（性能时钟）
 * @returns {Array<{t:number,x:number,y:number,z:number,yaw:number,hp:number,st:number,scale:number}>}
 */
export function makeBuf(now = performance.now()) {
  const buf = [];
  buf._last = null;
  buf._lastAt = now;          // 刚建出来先给一个宽限期：还没收到第一帧也不算失联
  return buf;
}

/** 清空缓冲以及采样状态（重连/回收时调用，保证新实体从干净状态起步） */
export function resetBuf(buf, now = performance.now()) {
  if (!buf) return buf;
  buf.length = 0;
  buf._last = null;
  buf._lastAt = now;
  return buf;
}

/** 上次收到快照的时刻；从没收到过（且缓冲是裸 [] 建的）时返回 null */
export function lastSnapshotAt(buf) {
  return buf && buf._lastAt != null ? buf._lastAt : null;
}

/**
 * 是否失联：超过 max 毫秒没有新快照。
 * 从没收到过快照的缓冲返回 false（由 makeBuf 设的宽限期负责，别把刚落地的实体立刻回收）。
 */
export function isStale(buf, now = performance.now(), max = STALE_MS) {
  const at = lastSnapshotAt(buf);
  return at != null && now - at > max;
}

/**
 * @param {Array<{t,x,y,z,yaw,hp,st}>} buf 快照缓冲（按时间升序）
 * @param {number} now performance.now()
 * @returns {{x:number,y:number,z:number,yaw:number,hp:number,st:number,speed:number,scale:number,held:boolean}|null}
 */
export function sample(buf, now = performance.now()) {
  if (!buf || !buf.length) return null;
  const newest = buf[buf.length - 1];
  const last = buf._last || null;

  // 保持上一帧渲染位置：hp / 倒地 / 体型仍取最新值（这些不是位置，断流时也要跟着服务端）
  const hold = (src) => {
    const out = {
      x: src.x, y: src.y, z: src.z, yaw: src.yaw,
      hp: newest.hp, st: newest.st,
      scale: newest.scale ?? src.scale ?? 1,
      speed: 0, held: true,
    };
    buf._last = out;
    return out;
  };

  // 只有一帧：没法插值。有上一帧渲染位置就钉在原地；第一次渲染则用这一帧起步（别从原点冒出来）。
  if (buf.length < 2) return hold(last || newest);

  const target = now - REMOTE_DELAY;
  let a = null, b = null;
  for (let i = buf.length - 1; i >= 0; i--) {
    if (buf[i].t <= target) { a = buf[i]; b = buf[i + 1] || null; break; }
  }
  // 目标落在缓冲区间的外面：数据还没攒够（target < 第一帧）或服务端断流（target > 最后一帧）。
  // 两种情况都不许瞬移 —— 保持上一帧渲染位置，等 target 进入区间后自然接上。
  // 第一次渲染时分别用第一帧 / 最后一帧起步（别越过还没轮到的那一段）。
  if (!a) return hold(last || buf[0]);
  if (!b) return hold(last || a);

  let { x, y, z, yaw, st, hp, scale } = a;
  let speed = 0;
  const span = Math.max(1, b.t - a.t);
  const k = Math.min(1, Math.max(0, (target - a.t) / span));
  speed = Math.hypot(b.x - a.x, b.z - a.z) / (span / 1000);
  x += (b.x - x) * k; y += (b.y - y) * k; z += (b.z - z) * k;
  const dyaw = ((b.yaw - a.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  yaw = a.yaw + dyaw * k;
  if (b.st & 1) st = b.st;              // 倒地位要立刻生效（别插值）
  hp = b.hp;
  if (b.scale != null) scale = b.scale; // 体型也别插值，直接取最新
  const out = { x, y, z, yaw, hp, st, speed, scale, held: false };
  buf._last = out;
  return out;
}

/**
 * 往缓冲里塞一帧（各处统一裁剪长度，避免无限增长；同时刷新失联计时）。
 * @param {number} [t] 采样时刻（默认 performance.now()；自测里传固定值才能造出确定的时间序列）
 */
export function push(buf, x, z, y, yaw, hp, st, scale = 1, max = 12, t = performance.now()) {
  buf.push({ t, x, z, y, yaw, hp, st, scale });
  buf._lastAt = t;
  while (buf.length > max) buf.shift();
  return buf;
}
