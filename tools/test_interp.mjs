// js/interp.js 的共享快照采样回归（纯 Node，不需要浏览器）。
// 覆盖三类会在联机里露馅的场景：
//   ① 新实体进场只有一帧 —— 不许从原点冒出来或瞬移，保持第一帧位置等第二帧；
//   ② 断流（目标时刻落在缓冲区间外）—— 保持上一帧渲染位置；超过阈值 isStale=true；
//   ③ 重连换 id —— resetBuf 后新实体从干净缓冲起步，不复用旧位置。
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const { sample, push, makeBuf, resetBuf, isStale, lastSnapshotAt, REMOTE_DELAY, STALE_MS } =
  await import(pathToFileURL(path.resolve('js/interp.js')).href);

const fails = [];
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + detail}`);
  if (!cond) fails.push(name);
};
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const P = (buf, x, z, t, extra = {}) => push(buf, x, z, extra.y ?? 0, extra.yaw ?? 0, extra.hp ?? 100,
  extra.st ?? 0, extra.scale ?? 1, 12, t);

// ---- 0) 常量只有一处定义：延迟/失联阈值都由 interp.js 导出，main.js 不许再写死 ----
const mainSrc = fs.readFileSync('js/main.js', 'utf8');
check('延迟常量只在 interp.js 定义（main.js 没有第二份 110）',
  !/const\s+REMOTE_DELAY\s*=/.test(mainSrc) && !/const\s+STALE_MS\s*=/.test(mainSrc));
check('main.js 从 interp.js 导入 REMOTE_DELAY / STALE_MS',
  /from '\.\/interp\.js'/.test(mainSrc) && /REMOTE_DELAY/.test(mainSrc) && /STALE_MS/.test(mainSrc));

// ---- 1) 空缓冲 ----
check('空缓冲 sample 返回 null', sample(makeBuf(0), 0) === null);

// ---- 2) 单帧：不瞬移，渲染在第一帧位置 ----
{
  const buf = makeBuf(0);
  P(buf, 5, 7, 0);
  const s0 = sample(buf, 0);
  check('单帧：有采样结果（不会掉帧）', !!s0);
  check('单帧：渲染位置 = 帧位置', near(s0.x, 5) && near(s0.z, 7), JSON.stringify(s0));
  check('单帧：标记 held', s0.held === true);

  // 第二帧到达，但目标时刻（now-DELAY）还在两帧之前 → 仍然保持上一帧渲染位置
  P(buf, 9, 7, 50);
  const s1 = sample(buf, 50);                 // target = 50-110 < 0
  check('第二帧刚到、目标还没进区间：保持上一帧渲染位置（不跳变）',
    near(s1.x, 5) && near(s1.z, 7) && s1.held === true, JSON.stringify(s1));

  // 目标进入区间 → 才真正插值
  const s2 = sample(buf, 110 + 25);           // target = 25 → 两帧中点
  check('目标进入区间后才插值（中点）', near(s2.x, 7) && s2.held === false, JSON.stringify(s2));
}

// ---- 3) 新实体：缓冲里只有一帧时不能从 (0,0,0) 冒出来 ----
{
  const buf = makeBuf(0);
  P(buf, 30, -4, 0);
  const s = sample(buf, 500);                 // 单帧且目标远在之后
  check('单帧 + 目标靠后：停在唯一的帧位置，而不是原点', near(s.x, 30) && near(s.z, -4),
    JSON.stringify(s));
}

// ---- 4) 断流：停在最后渲染位置，超过阈值判失联 ----
{
  const buf = makeBuf(0);
  P(buf, 0, 0, 1000);
  P(buf, 2, 0, 1050);
  const moving = sample(buf, 1140);           // target=1030 → 区间内（1000~1050，k=0.6）
  check('断流前正常插值', !moving.held && near(moving.x, 1.2), JSON.stringify(moving));
  const frozen = sample(buf, 1300);           // target=1190 → 落在最后一帧之后
  check('断流后保持上一帧渲染位置', frozen.held === true && near(frozen.x, moving.x),
    JSON.stringify({ moving, frozen }));
  check('断流未到阈值：isStale=false', isStale(buf, 1050 + STALE_MS - 1) === false);
  check('断流超过阈值：isStale=true', isStale(buf, 1050 + STALE_MS + 1) === true);
  check('lastSnapshotAt 跟随最新一帧', lastSnapshotAt(buf) === 1050, String(lastSnapshotAt(buf)));
  // hp/倒地这些"非位置量"断流时仍取最新值
  const buf2 = makeBuf(0);
  P(buf2, 0, 0, 0, { hp: 100 });
  P(buf2, 0, 0, 20, { hp: 40, st: 1 });
  const s = sample(buf2, 500);
  check('断流时 hp/倒地仍取最新帧', s.hp === 40 && (s.st & 1) === 1, JSON.stringify(s));
}

// ---- 5) 缓冲突变（回收再建 / 换 id）：从干净状态起步 ----
{
  const buf = makeBuf(0);
  P(buf, 8, 8, 0);
  sample(buf, 0);                             // 留下 _last
  resetBuf(buf, 2000);
  check('resetBuf 清空缓冲与采样状态', buf.length === 0 && buf._last === null);
  check('resetBuf 后不会立刻失联（重新计时）', isStale(buf, 2000 + STALE_MS - 1) === false);
  P(buf, -20, 3, 2500);
  const s = sample(buf, 2500);
  check('换 id 后新缓冲不复用旧位置', near(s.x, -20) && near(s.z, 3), JSON.stringify(s));
}

// ---- 6) 裁剪长度不丢最新帧 ----
{
  const buf = makeBuf(0);
  for (let i = 0; i < 20; i++) P(buf, i, 0, i * 50);
  check('缓冲裁剪到 12 帧', buf.length === 12, String(buf.length));
  check('裁剪后最后一帧是最新帧', buf[buf.length - 1].x === 19);
  check('裁剪后 _lastAt 是最新帧时间', lastSnapshotAt(buf) === 19 * 50);
}

// ---- 7) 常量语义 ----
check('REMOTE_DELAY 是 110ms 的渲染延迟', REMOTE_DELAY === 110, String(REMOTE_DELAY));
check('STALE_MS 是 3 秒失联阈值', STALE_MS === 3000, String(STALE_MS));

console.log();
if (fails.length) {
  console.log(`失败 ${fails.length} 项：${fails.join('，')}`);
  process.exit(1);
}
console.log('全部通过');
