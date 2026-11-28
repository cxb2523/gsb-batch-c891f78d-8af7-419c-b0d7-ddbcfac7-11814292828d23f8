// Minimal Cesium mock used by the unit tests.
// Only the APIs touched by RippleMarker / clickDispatcher are implemented.

export class Color {
    constructor(
        public red = 1,
        public green = 1,
        public blue = 1,
        public alpha = 1,
    ) {}

    static WHITE = new Color(1, 1, 1, 1);
    static BLACK = new Color(0, 0, 0, 1);
    static TRANSPARENT = new Color(0, 0, 0, 0);

    static fromCssColorString(value: string): Color {
        const rgba = /rgba?\(([^)]+)\)/.exec(value);
        if (rgba) {
            const parts = rgba[1].split(',').map((v) => parseFloat(v.trim()));
            return new Color(parts[0] / 255, parts[1] / 255, parts[2] / 255, parts[3] ?? 1);
        }
        return new Color(1, 1, 1, 1);
    }

    static fromAlpha(color: Color, alpha: number): Color {
        return new Color(color.red, color.green, color.blue, alpha);
    }

    withAlpha(alpha: number): Color {
        return new Color(this.red, this.green, this.blue, alpha);
    }
}

export class Cartesian2 {
    constructor(public x = 0, public y = 0) {}
}

export class Cartesian3 {
    constructor(public x = 0, public y = 0, public z = 0) {}
    static fromDegrees(lon: number, lat: number, height = 0): Cartesian3 {
        return new Cartesian3(lon, lat, height);
    }
}

export class CallbackProperty {
    constructor(public callback: (time?: any) => any, public isConstant = false) {}
    getValue(time?: any) {
        return this.callback(time);
    }
}

export class ConstantProperty {
    constructor(public value: any) {}
    getValue() {
        return this.value;
    }
}

export class ColorMaterialProperty {
    constructor(public color: any) {}
}

export class PolygonHierarchy {
    constructor(public positions: any[]) {}
}

export class JulianDate {
    static toDate(date: any): Date {
        return date instanceof Date ? date : new Date(date);
    }
}

export class Cartographic {
    constructor(
        public longitude = 0,
        public latitude = 0,
        public height = 0,
    ) {}
    static fromCartesian(cartesian: any): Cartographic {
        return new Cartographic(cartesian?.x ?? 0, cartesian?.y ?? 0, cartesian?.z ?? 0);
    }
}

export const Math = {
    toDegrees(radians: number): number {
        return (radians * 180) / globalThis.Math.PI;
    },
    toRadians(degrees: number): number {
        return (degrees * globalThis.Math.PI) / 180;
    },
    PI_OVER_TWO: globalThis.Math.PI / 2,
};

export const LabelStyle: { FILL_AND_OUTLINE: number } = { FILL_AND_OUTLINE: 2 };
export const VerticalOrigin: { CENTER: number; BOTTOM: number; TOP: number } = { CENTER: 0, BOTTOM: 1, TOP: -1 };
export const HorizontalOrigin: { CENTER: number; LEFT: number; RIGHT: number } = { CENTER: 0, LEFT: 1, RIGHT: -1 };
export const ScreenSpaceEventType: { LEFT_CLICK: number } = { LEFT_CLICK: 2 };

// Type-only placeholders so the real source keeps type-checking against the mock.
export interface Entity {
    id?: string;
    show?: boolean;
    polygon?: any;
    ellipse?: any;
    label?: any;
    billboard?: any;
    [key: string]: any;
}

export interface Viewer {
    entities: { add: (descriptor: any) => Entity; remove: (entity: Entity) => boolean };
    scene: any;
    camera: any;
    clock?: any;
    screenSpaceEventHandler: any;
    [key: string]: any;
}

