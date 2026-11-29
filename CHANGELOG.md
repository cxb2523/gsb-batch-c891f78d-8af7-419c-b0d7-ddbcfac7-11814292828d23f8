# Changelog

All notable changes to **GuanXue (观穴) 3D Oriental Acupoint Atlas** are documented in this file.

## [Unreleased]

### 子午流注当令状态实时刷新
- 将「当令时辰」收归单一可刷新来源（`src/scene/shichen.js`）：胶囊文本、罗盘高亮扇区、点击胶囊后的经脉筛选与首个 3D 穴位选中全部派生自同一次刷新快照，不再各自读取系统时间。
- 新增跨时辰边界自动刷新，并在页面长时间挂起后经 `visibilitychange` / `focus` / `pageshow` 恢复时立即补算；同一时辰内重复触发不重建纹理。
- 用户手动切换经脉筛选后，边界刷新不再强行覆盖其选择；点击胶囊仍跳转到最新当令经脉。
- 罗盘纹理与网格生命周期抽离到 `src/scene/compass.js`，重建后立即释放旧纹理、旧材质与旧几何，避免反复刷新累积显存。
- 新增 `tests/shichen.test.mjs`：以可注入时间源校验十二时辰映射（含 23:00 子时、01:00 丑时边界）、胶囊/罗盘索引/点击目标一致性、手动筛选保护与资源释放。

## [2.0.0] - 2026-11-13

### Architecture & Engineering Standards
- Restructured the repository from a flat `/docs` bundle into a standard modular codebase (`src/data`, `src/scene`, `src/styles`, `src/vendor`, `scripts`, `tests`, `assets`, `licenses`).
- Moved `index.html` and `.nojekyll` to repository root so GitHub Pages deploys cleanly from `/ (root)`.
- Added root `MIT LICENSE`, `package.json` (`type: "module"`), `.editorconfig`, `.gitignore`, `CONTRIBUTING.md`, `.github/ISSUE_TEMPLATE/`, and GitHub Actions CI (`npm run check` & `npm test`).
- Added zero-dependency Node static dev server (`scripts/dev-server.mjs`), link/import integrity checker (`scripts/check-integrity.mjs`), and `node:test` test suite (`tests/atlas.test.mjs`).

### 3D Rendering & UI/UX Upgrade
- Upgraded WebGL rendering with equirectangular studio reflection dome and custom GLSL sculptural shaders (`jade`, `bronze`, `xray`, `ivory`).
- Added dynamic 12-branch **Ziwu Liuzhu (子午流注)** celestial compass pedestal synced with current system time and active meridian shortcut (`#shichenBtn`).
- Added surface-normal glowing golden light needle (`needleGroup`) and breathing dual reticle for the active acupoint.
- Upgraded meridian conduits to surface-hugging `CatmullRomCurve3` tubes and fixed world-space scaling artifacts.
- Upgraded 149 traditional symptom associations in `src/scene/effects.js` with animated gold-to-cyan GLSL Qi wave shaders, target halos, and non-overlapping SVG elbow leader callouts (`#leaderLines`).
- Redesigned UI around deep obsidian ink / celadon jade / imperial gold editorial theme with 4x4 meridian filter matrix, special-point seal badges, meridian progression bar, and keyboard navigation (`/`, `←`, `→`, `Escape`).
