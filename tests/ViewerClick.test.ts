import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ViewerClick } from '../src/ViewerClick';
import { registerSharedClick } from '../src/RippleMarker/clickDispatcher';
import { createFakeViewer, clickBlank } from './helpers/fakeViewer';

const LEFT_CLICK = 2;

test('ViewerClick 空白点击回调经纬度', () => {
    const viewer = createFakeViewer();
    (viewer as any).scene.pick = () => undefined;
    (viewer as any).scene.pickPosition = () => ({ x: 0, y: 0 });
    (viewer as any).camera.pickEllipsoid = () => undefined;

    const received: Array<[number, number]> = [];
    const off = ViewerClick(viewer as any, (lon, lat) => received.push([lon, lat]));

    clickBlank(viewer);
    assert.equal(received.length, 1);

    off();
});

test('RippleMarker 接管 LEFT_CLICK 后，ViewerClick 的注销不会误删共享分发', () => {
    const viewer = createFakeViewer();
    const clicked: string[] = [];
    (viewer as any).scene.pickPosition = () => ({ x: 0, y: 0 });
    (viewer as any).camera.pickEllipsoid = () => undefined;

    const off = ViewerClick(viewer as any, () => clicked.push('viewer'));

    // RippleMarker 注册时会保存并接管原 LEFT_CLICK
    const unregister = registerSharedClick(viewer as any, LEFT_CLICK, {
        markerId: 'a',
        data: { name: 'A' },
        lon: 0,
        lat: 0,
        entityIds: ['a_face_0'],
        onClick: (data) => clicked.push(data.name),
    });
    const shared = viewer.screenSpaceEventHandler.getInputAction(LEFT_CLICK);

    // 调用 ViewerClick 的注销：当前动作已是共享分发，不应删除
    off();
    assert.equal(viewer.screenSpaceEventHandler.getInputAction(LEFT_CLICK), shared, '共享分发不应被误删');

    // 空白点击仍会转发给原来的 ViewerClick 回调
    clickBlank(viewer);
    assert.deepEqual(clicked, ['viewer']);

    unregister();
});

test('共享分发已撤销后，ViewerClick 注销可以正常移除', () => {
    const viewer = createFakeViewer();
    const off = ViewerClick(viewer as any, () => {});
    off();
    assert.equal(viewer.screenSpaceEventHandler.getInputAction(LEFT_CLICK), undefined);
});
