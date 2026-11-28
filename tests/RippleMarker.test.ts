import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { RippleMarker } from '../src/RippleMarker';
import { getSharedClickMarkerCount } from '../src/RippleMarker/clickDispatcher';
import { createFakeViewer, clickBlank, clickEntity, installFakeClock, type FakeViewer } from './helpers/fakeViewer';

let clock: ReturnType<typeof installFakeClock>;

beforeEach(() => {
    clock = installFakeClock();
});

afterEach(() => {
    clock.restore();
});

function addMarker(
    viewer: FakeViewer,
    overrides: Partial<Parameters<typeof RippleMarker>[1]> = {},
    label = 'm',
) {
    return RippleMarker(viewer as any, {
        lon: 116.4,
        lat: 39.9,
        id: `marker-${label}`,
        label: { text: label },
        heightResponsive: { enabled: true, updateInterval: 100 },
        ...overrides,
    });
}

function faceIds(viewer: FakeViewer): string[] {
    return viewer.entities.values.map((entity) => entity.id!).filter((id) => id.includes('_face_'));
}

function waves(viewer: FakeViewer): any[] {
    return viewer.entities.values.filter((entity) => entity.id!.includes('_wave_'));
}

test('同一 Viewer 上多个标点只注册一次 LEFT_CLICK，点击归属正确', () => {
    const viewer = createFakeViewer();
    const clicked: string[] = [];

    addMarker(viewer, { onClick: (data) => clicked.push(data.name), data: { name: 'A' } }, 'A');
    addMarker(viewer, { onClick: (data) => clicked.push(data.name), data: { name: 'B' } }, 'B');

    assert.equal(viewer.screenSpaceEventHandler.setCalls, 1);
    assert.equal(getSharedClickMarkerCount(viewer as any), 2);

    clickEntity(viewer, 'marker-A_face_1');
    clickEntity(viewer, 'marker-B_face_2');
    assert.deepEqual(clicked, ['A', 'B']);
});

test('逐个移除标点：被移除的不再响应，其余仍可点击', () => {
    const viewer = createFakeViewer();
    const clicked: string[] = [];

    const markerA = addMarker(viewer, { onClick: (data) => clicked.push(data.name), data: { name: 'A' } }, 'A');
    addMarker(viewer, { onClick: (data) => clicked.push(data.name), data: { name: 'B' } }, 'B');
    addMarker(viewer, { onClick: (data) => clicked.push(data.name), data: { name: 'C' } }, 'C');

    markerA.remove();
    assert.equal(getSharedClickMarkerCount(viewer as any), 2);
    assert.equal(viewer.entities.getById('marker-A_face_0'), undefined, 'A 的实体应已移除');

    clickEntity(viewer, 'marker-A_face_0');
    assert.deepEqual(clicked, [], '已移除标点不再触发点击');

    clickEntity(viewer, 'marker-B_face_0');
    clickEntity(viewer, 'marker-C_face_0');
    assert.deepEqual(clicked, ['B', 'C']);

    assert.equal(viewer.screenSpaceEventHandler.getInputAction(2) !== undefined, true);
});

test('全部标点移除后撤销 LEFT_CLICK 与共享状态，空白点击交还 ViewerClick', () => {
    const viewer = createFakeViewer();
    const blanks: string[] = [];
    viewer.screenSpaceEventHandler.setInputAction(() => blanks.push('viewer'), 2);

    const markerA = addMarker(viewer, { onClick: () => {} }, 'A');
    const markerB = addMarker(viewer, { onClick: () => {} }, 'B');

    clickBlank(viewer);
    assert.deepEqual(blanks, ['viewer'], '空白点击仍能到达 ViewerClick');

    markerA.remove();
    markerB.remove();

    assert.equal(viewer.screenSpaceEventHandler.getInputAction(2) !== undefined, true);
    assert.equal(getSharedClickMarkerCount(viewer as any), 0);
    assert.equal(viewer._rippleMarkerClickState, undefined);
    assert.equal(viewer._rippleMarkers, undefined);

    clickBlank(viewer);
    assert.deepEqual(blanks, ['viewer', 'viewer']);
});

test('全部标点移除且原先没有其它 LEFT_CLICK 时，输入动作被完全撤销', () => {
    const viewer = createFakeViewer();
    const marker = addMarker(viewer, { onClick: () => {} }, 'A');
    assert.notEqual(viewer.screenSpaceEventHandler.getInputAction(2), undefined);

    marker.remove();

    assert.equal(viewer.screenSpaceEventHandler.getInputAction(2), undefined);
    assert.equal(viewer.screenSpaceEventHandler.removeCalls, 1);
    // 空白点击不会再抢占任何处理器
    assert.doesNotThrow(() => clickBlank(viewer));
});

test('重复调用 remove 幂等：不重复移除实体、不抛错', () => {
    const viewer = createFakeViewer();
    const marker = addMarker(viewer, { onClick: () => {} }, 'A');

    const removeSpy: string[] = [];
    const originalRemove = viewer.entities.remove;
    viewer.entities.remove = (entity) => {
        removeSpy.push(entity.id!);
        return originalRemove(entity);
    };

    assert.doesNotThrow(() => marker.remove());
    const firstAttempt = removeSpy.length;
    assert.ok(firstAttempt > 0);

    assert.doesNotThrow(() => marker.remove());
    assert.doesNotThrow(() => marker.remove());

    assert.equal(removeSpy.length, firstAttempt, '重复 remove 不得再次移除实体');
    assert.equal(viewer.screenSpaceEventHandler.removeCalls, 1, '共享分发只清理一次');
});

test('无 onClick 的标点不注册点击，也不影响其它标点的分发', () => {
    const viewer = createFakeViewer();
    const clicked: string[] = [];

    addMarker(viewer, {}, 'no-click');
    addMarker(viewer, { onClick: () => clicked.push('A') }, 'A');

    assert.equal(getSharedClickMarkerCount(viewer as any), 1);

    const noClick = viewer.entities.getById('marker-no-click_face_0');
    assert.ok(noClick);
    clickEntity(viewer, 'marker-no-click_face_0');
    assert.deepEqual(clicked, [], '无 onClick 的实体点击无回调');

    clickEntity(viewer, 'marker-A_face_0');
    assert.deepEqual(clicked, ['A']);
});

test('hide / setVisible(false) 后，高度响应式定时更新不得把实体重新显示', () => {
    const viewer = createFakeViewer({ cameraHeight: 1000 });
    const marker = addMarker(viewer, {}, 'A');

    marker.hide();
    assert.equal(viewer.entities.values.every((entity) => entity.show === false), true);

    // 相机高度大幅变化，触发高度响应式更新
    viewer.camera.positionCartographic.height = 9000;
    clock.tick(3);

    assert.equal(
        viewer.entities.values.every((entity) => entity.show === false),
        true,
        '隐藏后定时更新不得重新显示实体',
    );

    marker.setVisible(false);
    clock.tick(2);
    assert.equal(viewer.entities.values.every((entity) => entity.show === false), true);
});

test('再次 show 后恢复可见，并继续按相机高度更新缩放与透明度', () => {
    const viewer = createFakeViewer({ cameraHeight: 5000 });
    const marker = addMarker(viewer, {}, 'A');

    marker.hide();
    marker.show();

    assert.equal(viewer.entities.values.every((entity) => entity.show === true), true);

    // 相机高度变化后，标签缩放/波纹透明度继续更新
    const labelEntity = viewer.entities.getById('marker-A_label')!;
    const beforeScale = labelEntity.label.scale.getValue();
    viewer.camera.positionCartographic.height = 6000;
    clock.tick(2);
    const afterScale = labelEntity.label.scale.getValue();
    assert.notEqual(afterScale, beforeScale, '可见时高度响应式缩放应继续生效');

    // 波纹实体仍然存在，且其 radius 回调在可见状态下持续生效
    const wave = waves(viewer)[0];
    assert.ok(wave, '波纹实体应存在');
    assert.ok(wave.ellipse.semiMajorAxis.getValue() >= 1);
});

test('setVisible(true) 恢复可见', () => {
    const viewer = createFakeViewer();
    const marker = addMarker(viewer, {}, 'A');

    marker.setVisible(false);
    assert.equal(viewer.entities.values.every((entity) => entity.show === false), true);

    marker.setVisible(true);
    assert.equal(viewer.entities.values.every((entity) => entity.show === false), false);
});

test('销毁后定时器与 postRender 监听全部停止', () => {
    const viewer = createFakeViewer();
    const marker = addMarker(viewer, {}, 'A');

    assert.equal(clock.size, 1, '应创建高度响应式定时器');
    assert.equal(viewer.scene.postRenderListeners.size, 1, '应添加 postRender 监听');

    marker.remove();

    assert.equal(clock.size, 0, '定时器应被清除');
    assert.equal(viewer.scene.postRenderListeners.size, 0, 'postRender 监听应被移除');

    // 之后再触发时钟/渲染也不会报错或复活实体
    clock.tick(2);
    for (const listener of viewer.scene.postRenderListeners) listener();
    assert.equal(viewer.entities.values.length, 0);
});

test('loops 有限时，postRender 到时间自动 remove 并清理', () => {
    const viewer = createFakeViewer();
    addMarker(viewer, { loops: 1, duration: 0, onClick: () => {} }, 'A');
    assert.equal(viewer.scene.postRenderListeners.size, 1);

    for (const listener of Array.from(viewer.scene.postRenderListeners)) listener();

    assert.equal(viewer.entities.values.length, 0);
    assert.equal(viewer.scene.postRenderListeners.size, 0);
    assert.equal(clock.size, 0);
    assert.equal(getSharedClickMarkerCount(viewer as any), 0);
});

test('非有限 loops 的标点移除后，其它标点的渲染监听不受影响', () => {
    const viewer = createFakeViewer();
    const markerA = addMarker(viewer, {}, 'A');
    addMarker(viewer, {}, 'B');

    assert.equal(viewer.scene.postRenderListeners.size, 2);
    markerA.remove();
    assert.equal(viewer.scene.postRenderListeners.size, 1);
    assert.equal(clock.size, 1);
});
