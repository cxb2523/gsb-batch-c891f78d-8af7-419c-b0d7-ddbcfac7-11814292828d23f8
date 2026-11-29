import test from 'node:test';
import assert from 'node:assert/strict';

import {channels} from '../src/data/catalog.js';
import {
  SHICHEN_ORDER,
  resolveShichen,
  shichenSnapshot,
  msUntilNextShichenBoundary,
  createShichenClock,
  createShichenController
} from '../src/data/shichen.js';

const channelNames = new Set(channels.map(c => c.name));
const at = (hour, minute = 0, second = 0) => new Date(2026, 10, 30, hour, minute, second, 0);

test('十二时辰顺序稳定且每条经脉都存在于十四经目录中', () => {
  assert.equal(SHICHEN_ORDER.length, 12);
  assert.deepEqual(
    SHICHEN_ORDER.map(s => s.branch),
    ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥']
  );
  for (const segment of SHICHEN_ORDER) {
    assert.equal(channelNames.has(segment.meridian), true, `${segment.shichen} 映射到未知经脉 ${segment.meridian}`);
  }
});

test('时辰到经脉映射覆盖子时/丑时两个午夜边界', () => {
  // 23:00 起子时，胆经当令；次日 01:00 转丑时，肝经当令。
  const ziStart = resolveShichen(at(23, 0));
  assert.equal(ziStart.branch, '子');
  assert.equal(ziStart.shichen, '子时');
  assert.equal(ziStart.meridian, '足少阳胆经');
  assert.equal(ziStart.branchIdx, 0);

  const beforeMidnight = resolveShichen(at(23, 59, 59));
  assert.equal(beforeMidnight.meridian, '足少阳胆经');
  assert.equal(beforeMidnight.branchIdx, 0);

  const midnight = resolveShichen(at(0, 0));
  assert.equal(midnight.meridian, '足少阳胆经', '00:00 仍属子时，不应翻到丑时');
  assert.equal(midnight.branchIdx, 0);

  const chouStart = resolveShichen(at(1, 0));
  assert.equal(chouStart.branch, '丑');
  assert.equal(chouStart.shichen, '丑时');
  assert.equal(chouStart.meridian, '足厥阴肝经');
  assert.equal(chouStart.branchIdx, 1);

  const justBeforeChou = resolveShichen(at(0, 59, 59));
  assert.equal(justBeforeChou.meridian, '足少阳胆经');
});

test('其余时辰边界按两小时整点切换', () => {
  const cases = [
    [2, 59, '足厥阴肝经', 1],
    [3, 0, '手太阴肺经', 2],
    [6, 59, '手阳明大肠经', 3],
    [7, 0, '足阳明胃经', 4],
    [11, 0, '手少阴心经', 6],
    [12, 59, '手少阴心经', 6],
    [13, 0, '手太阳小肠经', 7],
    [15, 0, '足太阳膀胱经', 8],
    [17, 0, '足少阴肾经', 9],
    [19, 0, '手厥阴心包经', 10],
    [21, 0, '手少阳三焦经', 11],
    [22, 59, '手少阳三焦经', 11]
  ];
  for (const [hour, minute, meridian, branchIdx] of cases) {
    const result = resolveShichen(at(hour, minute));
    assert.equal(result.meridian, meridian, `${hour}:${minute} 应映射到 ${meridian}`);
    assert.equal(result.branchIdx, branchIdx, `${hour}:${minute} 的罗盘索引应为 ${branchIdx}`);
  }
});

test('下一次时辰边界延迟计算跨午夜正确', () => {
  const hour = 60 * 60 * 1000;
  assert.equal(msUntilNextShichenBoundary(at(21, 30)), 1.5 * hour);
  assert.equal(msUntilNextShichenBoundary(at(23, 30)), 1.5 * hour);
  assert.equal(msUntilNextShichenBoundary(at(0, 30)), 0.5 * hour);
  assert.equal(msUntilNextShichenBoundary(at(12, 0)), hour);
});

test('刷新后胶囊文本、罗盘高亮索引与点击目标来自同一份快照', () => {
  let now = at(21, 0); // 亥时 · 三焦经
  const controller = createShichenController({now: () => now});

  assert.equal(controller.snapshot.meridian, '手少阳三焦经');
  assert.equal(controller.snapshot.compassBranchIdx, 11);

  // 同一时辰内重复刷新不产生变化，也不会重建。
  const same = controller.refresh();
  assert.equal(same.changed, false);
  assert.equal(same.snapshot.compassBranchIdx, 11);

  // 跨过 23:00 边界。
  now = at(23, 0);
  const {changed, snapshot, filter} = controller.refresh();
  assert.equal(changed, true);
  assert.equal(snapshot.text, '子时当令 · 足少阳胆经');
  assert.equal(snapshot.compassBranchIdx, 0);
  assert.equal(snapshot.branch, '子');
  assert.equal(filter, snapshot.meridian, '未手动筛选时筛选应跟随当令经脉');

  const click = controller.click();
  assert.equal(click.targetMeridian, snapshot.meridian);
  assert.equal(click.filter, snapshot.meridian);
  assert.equal(click.compassBranchIdx, snapshot.compassBranchIdx);
  assert.equal(click.snapshot.text, snapshot.text);
});

test('点击恒跳到最新当令经脉而不沿用加载时的旧值', () => {
  let now = at(9, 0); // 巳时 · 脾经
  const controller = createShichenController({now: () => now});
  assert.equal(controller.snapshot.meridian, '足太阴脾经');

  now = at(17, 30); // 酉时 · 肾经
  const click = controller.click();
  assert.equal(click.targetMeridian, '足少阴肾经');
  assert.equal(click.snapshot.text, '酉时当令 · 足少阴肾经');
  assert.equal(click.compassBranchIdx, 9);
  assert.equal(click.filter, '足少阴肾经');
  assert.equal(controller.snapshot.compassBranchIdx, 9);
});

test('用户手动切换筛选后，跨时辰刷新不覆盖其选择', () => {
  let now = at(21, 0);
  const controller = createShichenController({now: () => now});

  controller.applyManualFilter('手太阴肺经');
  now = at(23, 0);
  const {changed, snapshot, filter} = controller.refresh();
  assert.equal(changed, true);
  assert.equal(snapshot.meridian, '足少阳胆经');
  assert.equal(filter, '手太阴肺经', '手动选择必须保留');

  // 胶囊点击仍跳到最新当令经脉。
  const click = controller.click();
  assert.equal(click.targetMeridian, '足少阳胆经');
  assert.equal(click.filter, '足少阳胆经');
});

test('可注入时钟在页面长期挂起后能一次补算到最新时辰', () => {
  let now = at(8, 30);
  const clock = createShichenClock({now: () => now});
  assert.equal(clock.current.meridian, '足阳明胃经');
  const rev0 = clock.revision;

  // 模拟页面被挂起整段时间，期间跨过多个时辰边界。
  now = at(15, 10);
  const resumed = clock.refresh();
  assert.equal(resumed.changed, true);
  assert.equal(resumed.state.meridian, '足太阳膀胱经');
  assert.equal(resumed.state.branchIdx, 8);
  assert.ok(resumed.revision > rev0);

  // 同一时辰内再次触发不产生重复状态。
  const again = clock.refresh();
  assert.equal(again.changed, false);
  assert.equal(again.revision, resumed.revision);
});

test('快照字段与时辰计算一致', () => {
  const state = resolveShichen(at(5, 0));
  const snap = shichenSnapshot(state);
  assert.deepEqual(Object.keys(snap).sort(), ['branch', 'compassBranchIdx', 'meridian', 'shichen', 'text']);
  assert.equal(snap.compassBranchIdx, state.branchIdx);
  assert.equal(snap.text, `${state.shichen}当令 · ${state.meridian}`);
  assert.equal(snap.branch, '卯');
});
