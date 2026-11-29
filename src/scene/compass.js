// 太极子午流注罗盘底座：纹理绘制 + 网格生命周期管理。
//
// 刷新时只重建纹理/材质/几何，并在替换后立即释放旧资源，避免反复刷新累积显存。
// 同一高亮扇区重复触发时直接跳过，因此不会产生重复纹理。

import * as T from '../vendor/three.module.js';

export const COMPASS_SIZE = 4.8;
export const COMPASS_BRANCHES = Object.freeze([
  '子 · 胆', '丑 · 肝', '寅 · 肺', '卯 · 大肠',
  '辰 · 胃', '巳 · 脾', '午 · 心', '未 · 小肠',
  '申 · 膀胱', '酉 · 肾', '戌 · 心包', '亥 · 三焦'
]);

/** 绘制东方太极子午流注罗盘底座纹理（含当前时辰金光高亮扇区）。 */
export function createCompassPedestalTexture(activeBranchIdx) {
  const c = document.createElement('canvas');
  c.width = c.height = 1024;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const cx = 512, cy = 512;

  const bg = ctx.createRadialGradient(cx, cy, 12, cx, cy, 504);
  bg.addColorStop(0, 'rgba(110, 242, 222, 0.22)');
  bg.addColorStop(0.38, 'rgba(28, 78, 88, 0.14)');
  bg.addColorStop(0.84, 'rgba(10, 26, 36, 0.04)');
  bg.addColorStop(1, 'rgba(4, 10, 16, 0)');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 1024, 1024);

  // 高亮当前当令时辰扇区
  if (activeBranchIdx >= 0) {
    const startAng = (activeBranchIdx * Math.PI * 2) / 12 - Math.PI / 2 - Math.PI / 12;
    const endAng = startAng + Math.PI / 6;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, 466, startAng, endAng);
    ctx.closePath();
    const sg = ctx.createRadialGradient(cx, cy, 140, cx, cy, 466);
    sg.addColorStop(0, 'rgba(245, 204, 126, 0.04)');
    sg.addColorStop(0.65, 'rgba(245, 204, 126, 0.18)');
    sg.addColorStop(1, 'rgba(245, 204, 126, 0.06)');
    ctx.fillStyle = sg;
    ctx.fill();
    ctx.restore();
  }

  const rings = [
    [474, 'rgba(110, 242, 222, 0.36)', 2],
    [454, 'rgba(245, 204, 126, 0.28)', 1.2],
    [372, 'rgba(110, 242, 222, 0.26)', 1.5],
    [296, 'rgba(110, 242, 222, 0.18)', 1],
    [210, 'rgba(245, 204, 126, 0.26)', 1.5],
    [136, 'rgba(110, 242, 222, 0.3)', 1.2]
  ];
  for (const [r, stroke, lw] of rings) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw;
    ctx.stroke();
  }

  // 72 刻度线
  for (let i = 0; i < 72; i++) {
    const ang = (i * Math.PI * 2) / 72;
    const major = i % 6 === 0;
    const r1 = major ? 450 : 460;
    const r2 = 474;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
    ctx.lineTo(cx + Math.cos(ang) * r2, cy + Math.sin(ang) * r2);
    ctx.strokeStyle = major ? 'rgba(245, 204, 126, 0.65)' : 'rgba(110, 242, 222, 0.22)';
    ctx.lineWidth = major ? 2 : 1;
    ctx.stroke();
  }

  // 十二地支与十二正经刻度文字
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  COMPASS_BRANCHES.forEach((label, idx) => {
    const ang = (idx * Math.PI * 2) / 12 - Math.PI / 2;
    const isNow = idx === activeBranchIdx;
    ctx.save();
    ctx.translate(cx + Math.cos(ang) * 412, cy + Math.sin(ang) * 412);
    ctx.rotate(ang + Math.PI / 2);
    ctx.font = `${isNow ? '700 24px' : '600 21px'} "Songti SC", "Noto Serif SC", serif`;
    ctx.fillStyle = isNow ? 'rgba(255, 228, 168, 0.96)' : 'rgba(205, 240, 236, 0.56)';
    ctx.fillText(label, 0, 0);
    ctx.restore();

    const lineAng = ang + Math.PI / 12;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(lineAng) * 210, cy + Math.sin(lineAng) * 210);
    ctx.lineTo(cx + Math.cos(lineAng) * 454, cy + Math.sin(lineAng) * 454);
    ctx.strokeStyle = 'rgba(110, 242, 222, 0.13)';
    ctx.lineWidth = 1;
    ctx.stroke();
  });

  // 中心太极阴阳弧纹装饰
  ctx.strokeStyle = 'rgba(245, 204, 126, 0.22)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(cx, cy - 34, 34, -Math.PI / 2, Math.PI / 2);
  ctx.arc(cx, cy + 34, 34, -Math.PI / 2, Math.PI / 2, true);
  ctx.stroke();

  const tex = new T.CanvasTexture(c);
  tex.colorSpace = T.SRGBColorSpace;
  return tex;
}

function disposeMaterial(material) {
  if (!material) return;
  if (material.map) material.map.dispose();
  material.dispose();
}

/**
 * 创建罗盘网格并维护其高亮扇区。
 * setActiveBranch(idx) 只在 idx 变化时重建；重建后释放旧纹理、旧材质与旧几何。
 *
 * 可注入 textureFactory / geometryFactory / materialFactory，便于离线测试
 * 资源释放与幂等性，而无需真实的 canvas / WebGL。
 */
export function createCompassPedestal(scene, activeBranchIdx, {
  textureFactory = createCompassPedestalTexture,
  geometryFactory = () => new T.PlaneGeometry(COMPASS_SIZE, COMPASS_SIZE),
  materialFactory = map => new T.MeshBasicMaterial({
    map,
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending
  }),
  meshFactory = (geometry, material) => new T.Mesh(geometry, material)
} = {}) {
  let currentBranch = null;
  let mesh = null;
  let textureBuilds = 0;

  function build(idx) {
    const tex = textureFactory(idx);
    textureBuilds += 1;
    if (!tex) return null;
    const next = meshFactory(geometryFactory(), materialFactory(tex));
    next.rotation.x = -Math.PI / 2;
    next.position.y = 0.12;
    return next;
  }

  function release(target) {
    if (!target) return;
    scene.remove(target);
    disposeMaterial(target.material);
    target.geometry?.dispose();
  }

  function setActiveBranch(idx) {
    if (idx === currentBranch && mesh) return false;
    const next = build(idx);
    if (!next) return false;
    release(mesh);
    mesh = next;
    currentBranch = idx;
    scene.add(mesh);
    return true;
  }

  if (activeBranchIdx != null) setActiveBranch(activeBranchIdx);

  return {
    get mesh() {
      return mesh;
    },
    get activeBranch() {
      return currentBranch;
    },
    get textureBuilds() {
      return textureBuilds;
    },
    setActiveBranch,
    dispose() {
      release(mesh);
      mesh = null;
      currentBranch = null;
    }
  };
}
