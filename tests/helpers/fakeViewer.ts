import { ScreenSpaceEventType } from 'cesium';

export interface FakeEntity {
    id?: string;
    show: boolean;
    polygon?: any;
    ellipse?: any;
    label?: any;
    billboard?: any;
    [key: string]: any;
}

export interface FakeViewer {
    entities: {
        values: FakeEntity[];
        add: (descriptor: any) => FakeEntity;
        remove: (entity: FakeEntity) => boolean;
        getById: (id: string) => FakeEntity | undefined;
    };
    scene: {
        postRender: { addEventListener: (cb: () => void) => () => void };
        postRenderListeners: Set<() => void>;
        pick: (position: any) => any;
        requestRenderMode: boolean;
        globe: { ellipsoid: any };
    };
    camera: {
        positionCartographic: { height: number };
        position: { height: number };
    };
    clock: { shouldAnimate: boolean };
    screenSpaceEventHandler: FakeHandler;
    [key: string]: any;
}

export interface FakeHandler {
    actions: Map<number, (event: any) => void>;
    setCalls: number;
    removeCalls: number;
    setInputAction: (action: (event: any) => void, type: number) => void;
    removeInputAction: (type: number) => void;
    getInputAction: (type: number) => ((event: any) => void) | undefined;
    trigger: (type: number, event: any) => void;
}

export function createFakeHandler(): FakeHandler {
    const actions = new Map<number, (event: any) => void>();
    const handler: FakeHandler = {
        actions,
        setCalls: 0,
        removeCalls: 0,
        setInputAction(action, type) {
            handler.setCalls += 1;
            actions.set(type, action);
        },
        removeInputAction(type) {
            handler.removeCalls += 1;
            actions.delete(type);
        },
        getInputAction(type) {
            return actions.get(type);
        },
        trigger(type, event) {
            const action = actions.get(type);
            if (action) action(event);
        },
    };
    return handler;
}

export function createFakeViewer(options: { cameraHeight?: number } = {}): FakeViewer {
    const values: FakeEntity[] = [];
    const postRenderListeners = new Set<() => void>();

    const viewer: FakeViewer = {
        entities: {
            values,
            add(descriptor: any) {
                const entity: FakeEntity = { ...descriptor, show: descriptor.show ?? true };
                values.push(entity);
                return entity;
            },
            remove(entity: FakeEntity) {
                const index = values.indexOf(entity);
                if (index === -1) return false;
                values.splice(index, 1);
                return true;
            },
            getById(id: string) {
                return values.find((entity) => entity.id === id);
            },
        },
        scene: {
            postRender: {
                addEventListener(cb: () => void) {
                    postRenderListeners.add(cb);
                    return () => {
                        postRenderListeners.delete(cb);
                    };
                },
            },
            postRenderListeners,
            pick: () => undefined,
            requestRenderMode: true,
            globe: { ellipsoid: {} },
        },
        camera: {
            positionCartographic: { height: options.cameraHeight ?? 1000 },
            position: { height: options.cameraHeight ?? 1000 },
        },
        clock: { shouldAnimate: false },
        screenSpaceEventHandler: createFakeHandler(),
    };

    return viewer;
}

/** 模拟点击某个实体：让 scene.pick 返回该实体 */
export function pickEntity(viewer: FakeViewer, entityId: string): void {
    viewer.scene.pick = () => ({ id: { id: entityId } });
}

export function clickBlank(viewer: FakeViewer): void {
    viewer.scene.pick = () => undefined;
    viewer.screenSpaceEventHandler.trigger(ScreenSpaceEventType.LEFT_CLICK, { position: { x: 0, y: 0 } });
}

export function clickEntity(viewer: FakeViewer, entityId: string): void {
    pickEntity(viewer, entityId);
    viewer.screenSpaceEventHandler.trigger(ScreenSpaceEventType.LEFT_CLICK, { position: { x: 0, y: 0 } });
}

/** 极简假时钟：可手动推进，驱动 setInterval 回调 */
export function installFakeClock() {
    const intervals = new Map<number, () => void>();
    let nextId = 1;
    const originalSetInterval = globalThis.setInterval;
    const originalClearInterval = globalThis.clearInterval;

    (globalThis as any).setInterval = (cb: () => void) => {
        const id = nextId++;
        intervals.set(id, cb);
        return id;
    };
    (globalThis as any).clearInterval = (id: number) => {
        intervals.delete(id);
    };

    return {
        get size() {
            return intervals.size;
        },
        tick(times = 1) {
            for (let i = 0; i < times; i += 1) {
                for (const cb of Array.from(intervals.values())) cb();
            }
        },
        restore() {
            globalThis.setInterval = originalSetInterval;
            globalThis.clearInterval = originalClearInterval;
        },
    };
}
