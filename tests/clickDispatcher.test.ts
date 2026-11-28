import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ScreenSpaceEventType } from 'cesium';
import {
    registerSharedClick,
    getSharedClickMarkerCount,
    type SharedClickEntry,
} from '../src/RippleMarker/clickDispatcher';
import { createFakeViewer, clickBlank, clickEntity, type FakeViewer } from './helpers/fakeViewer';

const LEFT_CLICK = ScreenSpaceEventType.LEFT_CLICK;

function entry(id: string, calls: string[], markerId = id): SharedClickEntry {
    return {
        markerId,
        data: { id },
        lon: 1,
        lat: 2,
        entityIds: [`${id}_face_0`],
        onClick: (data) => calls.push(data.id),
    };
}

test('多个标点共享一次 LEFT_CLICK 注册', () => {
    const viewer = createFakeViewer();
    const calls: string[] = [];

    const unregisterA = registerSharedClick(viewer, LEFT_CLICK, entry('a', calls));
    const unregisterB = registerSharedClick(viewer, LEFT_CLICK, entry('b', calls));

    // 只调用了一次 setInputAction
    assert.equal(viewer.screenSpaceEventHandler.setCalls, 1);
    assert.equal(getSharedClickMarkerCount(viewer), 2);

    clickEntity(viewer, 'a_face_0');
    clickEntity(viewer, 'b_face_0');
    assert.deepEqual(calls, ['a', 'b']);

    unregisterA();
    unregisterB();
});

test('移除单个标点只注销自己的条目', () => {
    const viewer = createFakeViewer();
    const calls: string[] = [];

    const unregisterA = registerSharedClick(viewer, LEFT_CLICK, entry('a', calls));
    registerSharedClick(viewer, LEFT_CLICK, entry('b', calls));

    unregisterA();

    // 共享分发仍保留给 b
    assert.equal(getSharedClickMarkerCount(viewer), 1);
    assert.equal(viewer.screenSpaceEventHandler.getInputAction(LEFT_CLICK) !== undefined, true);

    clickEntity(viewer, 'a_face_0');
    assert.deepEqual(calls, [], '被移除的标点不应再触发点击');
    clickEntity(viewer, 'b_face_0');
    assert.deepEqual(calls, ['b'], '其它标点仍然响应点击');
});

test('最后一个标点移除后撤销共享 LEFT_CLICK 并清理挂载状态', () => {
    const viewer = createFakeViewer();
    const calls: string[] = [];

    const unregister = registerSharedClick(viewer, LEFT_CLICK, entry('a', calls));
    unregister();

    assert.equal(viewer.screenSpaceEventHandler.getInputAction(LEFT_CLICK), undefined);
    assert.equal(getSharedClickMarkerCount(viewer), 0);
    assert.equal(viewer._rippleMarkerClickState, undefined);
    assert.equal(viewer._rippleMarkers, undefined);
    assert.equal(viewer._rippleMarkerGlobalHandler, undefined);
});

test('注销函数幂等，重复调用不重复清理', () => {
    const viewer = createFakeViewer();
    const calls: string[] = [];

    const unregister = registerSharedClick(viewer, LEFT_CLICK, entry('a', calls));
    unregister();
    unregister();
    unregister();

    assert.equal(viewer.screenSpaceEventHandler.removeCalls, 1);
    assert.equal(getSharedClickMarkerCount(viewer), 0);
});

test('完全移除后空白点击不再被占用：重新注册会重新安装共享分发', () => {
    const viewer = createFakeViewer();
    const calls: string[] = [];

    const first = registerSharedClick(viewer, LEFT_CLICK, entry('a', calls));
    first();
    assert.equal(viewer.screenSpaceEventHandler.getInputAction(LEFT_CLICK), undefined);

    // 模拟后续再添加一个标点
    const second = registerSharedClick(viewer, LEFT_CLICK, entry('b', calls));
    assert.equal(viewer.screenSpaceEventHandler.setCalls, 2);
    clickEntity(viewer, 'b_face_0');
    assert.deepEqual(calls, ['b']);
    second();
});

test('注册前已有 LEFT_CLICK（如 ViewerClick）：空白点击转发，全部移除后恢复原处理器', () => {
    const viewer = createFakeViewer();
    const blankClicks: number[] = [];
    const previous = () => blankClicks.push(1);
    viewer.screenSpaceEventHandler.setInputAction(previous, LEFT_CLICK);

    const calls: string[] = [];
    const unregister = registerSharedClick(viewer, LEFT_CLICK, entry('a', calls));

    // 共享分发接管 LEFT_CLICK
    assert.notEqual(viewer.screenSpaceEventHandler.getInputAction(LEFT_CLICK), previous);

    // 点实体 -> 触发 marker 回调，不触发原处理器
    clickEntity(viewer, 'a_face_0');
    assert.deepEqual(calls, ['a']);
    assert.equal(blankClicks.length, 0);

    // 点空白 -> 交还原处理器
    clickBlank(viewer);
    assert.equal(blankClicks.length, 1);

    // 全部移除后恢复原处理器
    unregister();
    assert.equal(viewer.screenSpaceEventHandler.getInputAction(LEFT_CLICK), previous);
});

test('共享分发被后续 ViewerClick 覆盖后，新标点注册会重新装回分发', () => {
    const viewer = createFakeViewer();
    const calls: string[] = [];
    const unregisterA = registerSharedClick(viewer, LEFT_CLICK, entry('a', calls));

    // 模拟之后绑定的 ViewerClick 覆盖了 LEFT_CLICK
    const viewerClick = () => calls.push('viewer');
    viewer.screenSpaceEventHandler.setInputAction(viewerClick, LEFT_CLICK);

    const unregisterB = registerSharedClick(viewer, LEFT_CLICK, entry('b', calls));

    clickEntity(viewer, 'a_face_0');
    clickEntity(viewer, 'b_face_0');
    assert.deepEqual(calls, ['a', 'b'], '两个标点都应恢复可点击');

    clickBlank(viewer);
    assert.deepEqual(calls, ['a', 'b', 'viewer'], '空白点击转发给 ViewerClick');

    unregisterA();
    unregisterB();
    assert.equal(viewer.screenSpaceEventHandler.getInputAction(LEFT_CLICK), viewerClick);
});

test('onClick 抛错不影响同一次点击中的其它逻辑', () => {
    const viewer = createFakeViewer();
    const badEntry: SharedClickEntry = {
        markerId: 'bad',
        data: null,
        lon: 0,
        lat: 0,
        entityIds: ['bad_face_0'],
        onClick: () => {
            throw new Error('boom');
        },
    };
    const unregister = registerSharedClick(viewer, LEFT_CLICK, badEntry);
    assert.doesNotThrow(() => clickEntity(viewer, 'bad_face_0'));
    unregister();
});
