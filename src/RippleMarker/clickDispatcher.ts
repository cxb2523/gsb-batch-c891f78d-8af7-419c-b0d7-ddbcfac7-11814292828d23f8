/**
 * 同一 Viewer 上多个 RippleMarker 共享一次 LEFT_CLICK 分发。
 *
 * 设计要点：
 * 1. 只有带 `onClick` 的标点才会注册到共享分发中；
 * 2. 每个标点持有独立的注销函数，移除时只摘除自己的条目；
 * 3. 最后一个条目被移除后，撤销共享的 LEFT_CLICK 输入动作，并清除挂载在
 *    Viewer 上的共享状态；
 * 4. 如果注册共享分发之前 Viewer 上已经有 LEFT_CLICK 动作（例如 ViewerClick），
 *    会先保存并在撤销时恢复，保证空白处点击仍然交给原有处理器；
 * 5. 共享分发未命中任何标点时，会把事件转发给原有处理器。
 *
 * 本模块不直接导入 cesium，便于在没有 DOM / WebGL 的环境下做单元测试。
 */

export interface SharedClickPosition {
    lon: number;
    lat: number;
}

export interface SharedClickEntry {
    /** 标点唯一标识（用于调试与兼容旧字段） */
    markerId: string;
    /** 点击回调 */
    onClick: (data: any, position: SharedClickPosition) => void;
    /** 绑定数据 */
    data: any;
    /** 标点经度 */
    lon: number;
    /** 标点纬度 */
    lat: number;
    /** 该标点拥有的实体 id 列表 */
    entityIds: string[];
}

type ClickAction = (event: any) => void;

interface ViewerLike {
    scene?: {
        pick?: (position: any) => any;
    };
    screenSpaceEventHandler?: {
        setInputAction?: (action: ClickAction, type: number) => void;
        removeInputAction?: (type: number) => void;
        getInputAction?: (type: number) => ClickAction | undefined;
    };
    [key: string]: any;
}

interface SharedClickState {
    eventType: number;
    handler: ClickAction;
    markers: SharedClickEntry[];
    previousAction: ClickAction | undefined;
    hadPreviousAction: boolean;
}

/** 共享状态在 Viewer 上的挂载键（保留旧键名以兼容已有代码） */
const STATE_KEY = '_rippleMarkerClickState';
const LEGACY_MARKERS_KEY = '_rippleMarkers';
const LEGACY_HANDLER_KEY = '_rippleMarkerGlobalHandler';

function getPickedEntityId(viewer: ViewerLike, event: any): string | undefined {
    try {
        if (!viewer.scene || typeof viewer.scene.pick !== 'function') return undefined;
        const picked = viewer.scene.pick(event?.position);
        const pickedEntity = picked && picked.id;
        if (!pickedEntity) return undefined;
        if (typeof pickedEntity === 'string') return pickedEntity;
        return typeof pickedEntity.id === 'string' ? pickedEntity.id : undefined;
    } catch {
        return undefined;
    }
}

function createState(viewer: ViewerLike, eventType: number): SharedClickState {
    const handlerApi = viewer.screenSpaceEventHandler;
    let previousAction: ClickAction | undefined;
    let hadPreviousAction = false;
    try {
        if (handlerApi && typeof handlerApi.getInputAction === 'function') {
            previousAction = handlerApi.getInputAction(eventType);
            hadPreviousAction = previousAction !== undefined;
        }
    } catch {
        previousAction = undefined;
        hadPreviousAction = false;
    }

    const markers: SharedClickEntry[] = [];

    const state: SharedClickState = {
        eventType,
        markers,
        previousAction,
        hadPreviousAction,
        handler: (event: any) => {
            const pickedId = getPickedEntityId(viewer, event);
            if (pickedId) {
                for (const marker of state.markers) {
                    if (marker.entityIds.includes(pickedId)) {
                        try {
                            marker.onClick(marker.data, { lon: marker.lon, lat: marker.lat });
                        } catch (error) {
                            console.warn('RippleMarker: onClick handler failed:', error);
                        }
                        return;
                    }
                }
            }
            // 未命中任何标点：把空白处点击交还给原有的 LEFT_CLICK 处理器
            if (state.hadPreviousAction && state.previousAction) {
                try {
                    state.previousAction(event);
                } catch (error) {
                    console.warn('RippleMarker: previous click handler failed:', error);
                }
            }
        },
    };

    // 安装共享分发（会覆盖原有 LEFT_CLICK，由 handler 转发兜底）
    if (handlerApi && typeof handlerApi.setInputAction === 'function') {
        handlerApi.setInputAction(state.handler, eventType);
    }

    // 挂载共享状态；同时写入旧字段，保持兼容
    viewer[STATE_KEY] = state;
    viewer[LEGACY_MARKERS_KEY] = markers;
    viewer[LEGACY_HANDLER_KEY] = state.handler;

    return state;
}

function teardown(viewer: ViewerLike, state: SharedClickState): void {
    const handlerApi = viewer.screenSpaceEventHandler;
    // 仅当当前挂着的仍是共享分发时才撤销，避免误删后注册的其它处理器
    let sharedStillInstalled = true;
    try {
        if (handlerApi && typeof handlerApi.getInputAction === 'function') {
            const current = handlerApi.getInputAction(state.eventType);
            if (current !== undefined && current !== state.handler) {
                sharedStillInstalled = false;
            }
        }
    } catch {
        sharedStillInstalled = true;
    }

    try {
        if (
            sharedStillInstalled &&
            handlerApi &&
            typeof handlerApi.removeInputAction === 'function'
        ) {
            handlerApi.removeInputAction(state.eventType);
            // 恢复注册前已有的动作（例如 ViewerClick）
            if (state.hadPreviousAction && state.previousAction && typeof handlerApi.setInputAction === 'function') {
                handlerApi.setInputAction(state.previousAction, state.eventType);
            }
        }
    } catch (error) {
        console.warn('RippleMarker: failed to unregister shared click handler:', error);
    }

    if (viewer[STATE_KEY] === state) delete viewer[STATE_KEY];
    if (viewer[LEGACY_MARKERS_KEY] === state.markers) delete viewer[LEGACY_MARKERS_KEY];
    if (viewer[LEGACY_HANDLER_KEY] === state.handler) delete viewer[LEGACY_HANDLER_KEY];
}

function getOrCreateState(viewer: ViewerLike, eventType: number): SharedClickState {
    const existing = viewer[STATE_KEY] as SharedClickState | undefined;
    if (existing && existing.eventType === eventType) return existing;
    return createState(viewer, eventType);
}

/**
 * 确保共享分发仍挂在 Viewer 的 LEFT_CLICK 上。
 * 如果期间有别的代码（如 ViewerClick）覆盖了该输入动作，则把它记为新的事件
 * 转发目标并重新装回共享分发，保证后注册的标点依然可点击。
 */
function ensureInstalled(viewer: ViewerLike, state: SharedClickState): void {
    const handlerApi = viewer.screenSpaceEventHandler;
    if (!handlerApi || typeof handlerApi.setInputAction !== 'function') return;
    try {
        if (typeof handlerApi.getInputAction === 'function') {
            const current = handlerApi.getInputAction(state.eventType);
            if (current === state.handler) return;
            if (current !== undefined) {
                state.previousAction = current;
                state.hadPreviousAction = true;
            }
        }
        handlerApi.setInputAction(state.handler, state.eventType);
        viewer[LEGACY_HANDLER_KEY] = state.handler;
    } catch (error) {
        console.warn('RippleMarker: failed to install shared click handler:', error);
    }
}

/**
 * 注册一个标点的点击条目。
 * @returns 幂等的注销函数，只注销本条目；最后一个条目注销后完成全局清理。
 */
export function registerSharedClick(
    viewer: ViewerLike,
    eventType: number,
    entry: SharedClickEntry,
): () => void {
    const state = getOrCreateState(viewer, eventType);
    // 若共享分发被其它代码（如 ViewerClick）覆盖，重新装回，保证新标点可点击
    ensureInstalled(viewer, state);
    state.markers.push(entry);

    let active = true;
    return () => {
        if (!active) return;
        active = false;

        const index = state.markers.indexOf(entry);
        if (index !== -1) state.markers.splice(index, 1);

        if (state.markers.length === 0) {
            teardown(viewer, state);
        }
    };
}

/** 仅用于测试/调试：读取共享状态条目数量 */
export function getSharedClickMarkerCount(viewer: ViewerLike): number {
    const state = viewer[STATE_KEY] as SharedClickState | undefined;
    return state ? state.markers.length : 0;
}
