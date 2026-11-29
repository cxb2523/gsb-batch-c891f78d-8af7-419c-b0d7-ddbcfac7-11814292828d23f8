import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SHICHEN_CYCLE,
  shichenFromHour,
  shichenFromDate,
  msUntilNextShichen,
  describeShichen,
  createShichenStore,
  createShichenWatcher,
  createShichenController
} from '../src/scene/shichen.js';
import { createCompassPedestal } from '../src/scene/compass.js';
import { channels } from '../src/data/catalog.js';

const MERIDIAN_NAMES = new Set(channels.map(c => c.name));

test('十二时辰覆盖十二正经且名称均存在于经脉目录', () => {
  assert.equal(SHICHEN_CYCLE.length, 12);
  for (const [idx, entry] of SHICHEN_CYCLE.entries()) {
    assert.equal(entry.branchIdx, idx);
    assert.ok(entry.branch && entry.shichen, `缺少时辰信息: ${JSON.stringify(entry)}`);
    assert.equal(MERIDIAN_NAMES.has(entry.meridian), true, `未知经脉 ${entry.meridian}`);
  }
  assert.equal(new Set(SHICHEN_CYCLE.map(e => e.meridian)).size, 12);
});

test('子时/丑时边界：23:00 归胆经（子时），01:00 归肝经（丑时）', () => {
  const at23 = shichenFromHour(23);
  assert.equal(at23.branch, '子');
  assert.equal(at23.branchIdx, 0);
  assert.equal(at23.shichen, '子时');
  assert.equal(at23.meridian, '足少阳胆经');

  const at01 = shichenFromHour(1);
  assert.equal(at01.branch, '丑');
  assert.equal(at01.branchIdx, 1);
  assert.equal(at01.shichen, '丑时');
  assert.equal(at01.meridian, '足厥阴肝经');

  // 边界前一刻仍属前一时辰，边界后一刻进入新时辰。
  assert.equal(shichenFromHour(22.999).meridian, '手少阳三焦经');
  assert.equal(shichenFromHour(0.999).meridian, '足少阳胆经');
  assert.equal(shichenFromHour(1.001).meridian, '足厥阴肝经');
  assert.equal(shichenFromHour(23.999).meridian, '足少阳胆经');
  assert.equal(shichenFromHour(0).meridian, '足少阳胆经');
});

test('十二时辰整点边界映射正确', () => {
  const expected = [
    [23, '子时', '足少阳胆经'],
    [1, '丑时', '足厥阴肝经'],
    [3, '寅时', '手太阴肺经'],
    [5, '卯时', '手阳明大肠经'],
    [7, '辰时', '足阳明胃经'],
    [9, '巳时', '足太阴脾经'],
    [11, '午时', '手少阴心经'],
    [13, '未时', '手太阳小肠经'],
    [15, '申时', '足太阳膀胱经'],
    [17, '酉时', '足少阴肾经'],
    [19, '戌时', '手厥阴心包经'],
    [21, '亥时', '手少阳三焦经'],
    [22, '亥时', '手少阳三焦经'],
    [0, '子时', '足少阳胆经'],
    [2, '丑时', '足厥阴肝经']
  ];
  for (const [hour, shichen, meridian] of expected) {
    const result = shichenFromHour(hour);
    assert.equal(result.shichen, shichen, `${hour}:00 应为 ${shichen}`);
    assert.equal(result.meridian, meridian, `${hour}:00 当令 ${meridian}`);
  }
});

test('shichenFromDate 使用本地时分并归一化跨日时间', () => {
  const lateNight = shichenFromDate(new Date(2026, 0, 1, 23, 30, 0));
  assert.equal(lateNight.meridian, '足少阳胆经');
  const afterMidnight = shichenFromDate(new Date(2026, 0, 2, 0, 30, 0));
  assert.equal(afterMidnight.meridian, '足少阳胆经');
  const nextBranch = shichenFromDate(new Date(2026, 0, 2, 1, 0, 0));
  assert.equal(nextBranch.meridian, '足厥阴肝经');
  assert.equal(nextBranch.hour, 1);
});

test('msUntilNextShichen 指向下一个奇数整点且非负', () => {
  assert.equal(msUntilNextShichen(new Date(2026, 0, 1, 23, 30, 0)), 90 * 60000);
  assert.equal(msUntilNextShichen(new Date(2026, 0, 1, 23, 0, 0)), 2 * 3600000);
  assert.equal(msUntilNextShichen(new Date(2026, 0, 1, 0, 10, 0)), 50 * 60000);
});

test('可注入时间源：同一时辰内重复 refresh 不产生新快照', () => {
  let fakeHour = 23.2;
  const store = createShichenStore({ now: () => shichenDate(fakeHour) });
  const first = store.refresh();
  assert.equal(first.changed, true);
  assert.equal(first.snapshot.meridian, '足少阳胆经');

  const second = store.refresh();
  assert.equal(second.changed, false, '同一时辰内重复刷新不应标记变更');

  fakeHour = 1.2;
  const third = store.refresh();
  assert.equal(third.changed, true);
  assert.equal(third.snapshot.meridian, '足厥阴肝经');
});

test('刷新后胶囊文本、罗盘高亮索引、点击目标三者同源一致', () => {
  let fakeHour = 23.5;
  const store = createShichenStore({ now: () => shichenDate(fakeHour) });
  const view = () => describeShichen(store.refresh().snapshot);

  const initial = view();
  assert.equal(initial.capsuleText, '子时当令 · 足少阳胆经');
  assert.equal(initial.highlightBranch, 0);
  assert.equal(initial.clickMeridian, '足少阳胆经');

  fakeHour = 1.5;
  const refreshed = view();
  assert.equal(refreshed.capsuleText, '丑时当令 · 足厥阴肝经');
  assert.equal(refreshed.highlightBranch, 1);
  assert.equal(refreshed.clickMeridian, '足厥阴肝经');

  // 三者必须由同一次快照派生。
  assert.equal(SHICHEN_CYCLE[refreshed.highlightBranch].meridian, refreshed.clickMeridian);
  assert.ok(refreshed.capsuleText.endsWith(refreshed.clickMeridian));
});

test('罗盘构建/替换释放旧纹理、材质与几何，同一扇区不重复建纹理', () => {
  const added = [];
  const scene = {
    add: obj => added.push(obj),
    remove: obj => {
      const i = added.indexOf(obj);
      if (i >= 0) added.splice(i, 1);
    }
  };

  const disposed = { textures: 0, materials: 0, geometries: 0 };
  const textureFactory = () => ({ dispose: () => disposed.textures++ });
  const geometryFactory = () => ({ dispose: () => disposed.geometries++ });
  const materialFactory = map => ({ map, dispose() { disposed.materials++; } });
  const meshFactory = (geometry, material) => ({ geometry, material, rotation: {}, position: {} });

  const pedestal = createCompassPedestal(scene, 0, { textureFactory, geometryFactory, materialFactory, meshFactory });
  assert.equal(pedestal.activeBranch, 0);
  assert.equal(added.length, 1);
  assert.equal(pedestal.textureBuilds, 1);

  // 同一扇区重复触发：不重建、不新增纹理。
  assert.equal(pedestal.setActiveBranch(0), false);
  assert.equal(pedestal.textureBuilds, 1);
  assert.equal(added.length, 1);
  assert.equal(disposed.textures, 0);

  // 切换到新扇区：新增一个网格，旧纹理/材质/几何各释放一次。
  assert.equal(pedestal.setActiveBranch(1), true);
  assert.equal(pedestal.textureBuilds, 2);
  assert.equal(added.length, 1, '旧网格应已从场景移除');
  assert.equal(disposed.textures, 1);
  assert.equal(disposed.materials, 1);
  assert.equal(disposed.geometries, 1);

  // 多次刷新后只保留一份资源，不累积。
  for (const idx of [2, 3, 2, 3, 4]) pedestal.setActiveBranch(idx);
  assert.equal(added.length, 1);
  assert.equal(disposed.textures, pedestal.textureBuilds - 1);
  assert.equal(disposed.materials, pedestal.textureBuilds - 1);
  assert.equal(disposed.geometries, pedestal.textureBuilds - 1);

  pedestal.dispose();
  assert.equal(added.length, 0);
  assert.equal(disposed.textures, pedestal.textureBuilds);
});

test('定时刷新器：启动即刷新，stop 后不再触发，重复 start 不重复调度', () => {
  let fakeHour = 23.5;
  let refreshes = 0;
  let pending = [];
  const setTimer = fn => {
    const token = { fn };
    pending.push(token);
    return token;
  };
  const clearTimer = token => {
    pending = pending.filter(t => t !== token);
  };

  const watcher = createShichenWatcher({
    onRefresh: () => refreshes++,
    now: () => shichenDate(fakeHour),
    setTimer,
    clearTimer,
    maxIntervalMs: 60000
  });

  watcher.start();
  assert.equal(refreshes, 1, 'start 应立即刷新一次');
  assert.equal(pending.length, 1);

  watcher.start();
  assert.equal(pending.length, 1, '重复 start 不应重复调度');

  fakeHour = 1.2;
  const [token] = pending;
  clearTimer(token);
  token.fn();
  assert.equal(refreshes, 2, '边界 tick 应再次刷新');

  watcher.stop();
  assert.equal(pending.length, 0, 'stop 后应清除定时器');
  watcher.tick();
  assert.equal(refreshes, 2, 'stop 后 tick 不应刷新');
});

function shichenDate(hourFloat) {
  const h = Math.floor(hourFloat);
  const minutes = Math.round((hourFloat - h) * 60);
  return new Date(2026, 0, 1, h, minutes, 0, 0);
}

// 用可注入的时钟与伪造的经脉/穴位数据模拟 UI 协调器。
function harness(initialHour) {
  let fakeHour = initialHour;
  const state = {filter: '全部', filterSource: null, selected: null, view: null, compassIdx: null};
  const controller = createShichenController({
    now: () => shichenDate(fakeHour),
    setChannelFilter: (meridian, source) => {
      state.filter = meridian;
      state.filterSource = source;
    },
    selectFirstModeled: meridian => {
      state.selected = meridian;
      return true;
    },
    compass: {setActiveBranch: idx => (state.compassIdx = idx)},
    onView: view => (state.view = view)
  });
  return {
    controller,
    state,
    setHour: h => (fakeHour = h)
  };
}

test('点击胶囊跳到最新当令经脉并选中其首个 3D 穴位', () => {
  const {controller, state, setHour} = harness(23.5);
  controller.refresh();
  assert.equal(state.view.clickMeridian, '足少阳胆经');

  // 时间推进到丑时后再点击：必须跳到最新时辰而非旧快照。
  setHour(1.5);
  controller.followCurrent();
  assert.equal(state.filter, '足厥阴肝经');
  assert.equal(state.selected, '足厥阴肝经');
  assert.equal(state.compassIdx, 1);
  assert.equal(state.view.capsuleText, '丑时当令 · 足厥阴肝经');
  assert.equal(state.view.clickMeridian, state.filter);
});

test('用户手动切换经脉后，边界刷新不覆盖其选择；点击胶囊仍可跳回当令经脉', () => {
  const {controller, state, setHour} = harness(11.5);
  controller.refresh();
  assert.equal(state.compassIdx, 6);

  // 用户手动改选膀胱经。
  state.filter = '足太阳膀胱经';
  controller.noteManualFilter();

  // 跨过时辰边界到未时自动刷新：不能覆盖用户选择。
  setHour(13.5);
  controller.refreshIfFollowing();
  assert.equal(state.filter, '足太阳膀胱经', '手动筛选不应被边界刷新覆盖');
  assert.equal(state.view.clickMeridian, '手太阳小肠经', '胶囊仍应显示最新当令经脉');
  assert.equal(state.compassIdx, 7, '罗盘应指向最新时辰');

  // 点击胶囊后恢复跟随，跳回最新当令经脉。
  controller.followCurrent();
  assert.equal(state.filter, '手太阳小肠经');
  assert.equal(state.selected, '手太阳小肠经');
});

test('跟随状态下边界刷新同步胶囊、罗盘与筛选三者一致', () => {
  const {controller, state, setHour} = harness(19.5);
  controller.refresh();
  controller.followCurrent(); // 进入跟随
  assert.equal(state.filter, '手厥阴心包经');

  setHour(21.2);
  controller.refreshIfFollowing();
  assert.equal(state.filter, '手少阳三焦经');
  assert.equal(state.view.clickMeridian, '手少阳三焦经');
  assert.equal(state.compassIdx, 11);
  assert.equal(state.view.capsuleText, '亥时当令 · 手少阳三焦经');
});
