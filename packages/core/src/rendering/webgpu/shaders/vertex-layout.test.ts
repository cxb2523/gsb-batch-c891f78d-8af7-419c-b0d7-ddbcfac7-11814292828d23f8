import { describe, expect, it } from 'vitest';
import { builtin, location } from './attributes';
import { member, param, returns, struct } from './declarations';
import { vertexInput } from './vertex-interface';
import { vertexLayout } from './vertex-layout';

const VertexIn = struct('VertexIn', [
    member('position', 'vec3f', [location(0)]),
    member('color', 'vec4f', [location(1)]),
]);

describe('vertexLayout — mixed interface (defaults)', () => {
    const vin = vertexInput([
        VertexIn,
        param('instanceOffset', 'vec3f', [location(2)]),
        param('vertIdx', 'u32', [builtin('vertex_index')]),
    ]);

    it('packs every @location leaf into slot 0 with contiguous offsets; builtins stay out', () => {
        const layout = vertexLayout(vin);

        // Ready for createRenderPipeline's vertex.buffers.
        expect(layout.buffers).toEqual([
            {
                arrayStride: 40, // 12 (vec3f) + 16 (vec4f) + 12 (vec3f)
                stepMode: 'vertex',
                attributes: [
                    { format: 'float32x3', offset: 0, shaderLocation: 0 },
                    { format: 'float32x4', offset: 12, shaderLocation: 1 },
                    { format: 'float32x3', offset: 28, shaderLocation: 2 },
                ],
            },
        ]);

        // Per-attribute metadata, in interface declaration order, with byte offsets for packing.
        expect(layout.attributes).toEqual([
            {
                name: 'position',
                struct: 'VertexIn',
                slot: 0,
                shaderLocation: 0,
                format: 'float32x3',
                offset: 0,
                wgslType: 'vec3f',
            },
            {
                name: 'color',
                struct: 'VertexIn',
                slot: 0,
                shaderLocation: 1,
                format: 'float32x4',
                offset: 12,
                wgslType: 'vec4f',
            },
            {
                name: 'instanceOffset',
                slot: 0,
                shaderLocation: 2,
                format: 'float32x3',
                offset: 28,
                wgslType: 'vec3f',
            },
        ]);
        // The @builtin(vertex_index) leaf never enters the layout.
        expect(layout.attributes.map((a) => a.name)).not.toContain('vertIdx');
        expect(layout.slots).toHaveLength(1);
        expect(layout.slots[0].slot).toBe(0);
    });
});

describe('vertexLayout — per-instance slot', () => {
    const vin = vertexInput([
        VertexIn,
        param('instanceOffset', 'vec3f', [location(2)]),
        param('instanceTint', 'vec4f', [location(3)]),
    ]);
    const layout = vertexLayout(vin, {
        attributes: {
            2: { slot: 1, stepMode: 'instance' },
            3: { slot: 1, stepMode: 'instance' },
        },
    });

    it('splits attributes across slots, each slot accumulating offsets from zero', () => {
        expect(layout.buffers).toEqual([
            {
                arrayStride: 28,
                stepMode: 'vertex',
                attributes: [
                    { format: 'float32x3', offset: 0, shaderLocation: 0 },
                    { format: 'float32x4', offset: 12, shaderLocation: 1 },
                ],
            },
            {
                arrayStride: 28,
                stepMode: 'instance',
                attributes: [
                    { format: 'float32x3', offset: 0, shaderLocation: 2 },
                    { format: 'float32x4', offset: 12, shaderLocation: 3 },
                ],
            },
        ]);
        expect(layout.slots.map((s) => [s.slot, s.stepMode])).toEqual([
            [0, 'vertex'],
            [1, 'instance'],
        ]);
    });

    it('exposes per-slot byte offsets for the instance attributes', () => {
        const byName = new Map(layout.attributes.map((a) => [a.name, a]));
        expect(byName.get('instanceOffset')).toMatchObject({ slot: 1, offset: 0 });
        expect(byName.get('instanceTint')).toMatchObject({ slot: 1, offset: 12 });
    });

    it('rejects conflicting step modes within one slot', () => {
        expect(() =>
            vertexLayout(vin, {
                attributes: {
                    2: { slot: 1, stepMode: 'instance' },
                    3: { slot: 1, stepMode: 'vertex' },
                },
            })
        ).toThrow(/must share a stepMode/);
    });
});

describe('vertexLayout — unmappable types and invalid packing', () => {
    it('rejects WGSL types with no natural GPUVertexFormat, aggregating every failure', () => {
        const vin = vertexInput([
            param('half3', 'vec3h', [location(0)]), // no float16x3 exists
            param('flag', 'bool', [location(1)]), // bool is never vertex-buffer backed
        ]);
        expect(() => vertexLayout(vin)).toThrow(/vec3h[\s\S]*no natural GPUVertexFormat[\s\S]*bool/);
    });

    it('accepts an unmappable type when a compatible format is given explicitly', () => {
        const vin = vertexInput([param('uv', 'vec2h', [location(0)])]);
        const layout = vertexLayout(vin, { attributes: { 0: { format: 'float16x2' } } });
        expect(layout.buffers[0]).toEqual({
            arrayStride: 4,
            stepMode: 'vertex',
            attributes: [{ format: 'float16x2', offset: 0, shaderLocation: 0 }],
        });
    });

    it('rejects an explicit format whose shader-visible type differs from the leaf', () => {
        const vin = vertexInput([param('position', 'vec3f', [location(0)])]);
        expect(() => vertexLayout(vin, { attributes: { 0: { format: 'float32x4' } } })).toThrow(
            /shader-visible as 'vec4f'.*declares 'vec3f'/
        );
    });

    it('rejects a slot whose contiguous packing misaligns an attribute', () => {
        const vin = vertexInput([param('a', 'f32', [location(0)]), param('b', 'f32', [location(1)])]);
        // 'unorm8' packs to 1 byte, leaving 'b' (float32, alignment 4) at offset 1.
        expect(() => vertexLayout(vin, { attributes: { 0: { format: 'unorm8' } } })).toThrow(
            /offset 1, which is not a multiple of 4/
        );
    });

    it('rejects a slot whose stride is not a multiple of 4', () => {
        const vin = vertexInput([param('a', 'f32', [location(0)])]);
        expect(() => vertexLayout(vin, { attributes: { 0: { format: 'unorm8' } } })).toThrow(
            /arrayStride would be 1, which is not a multiple of 4/
        );
    });

    it('rejects overrides that target locations the interface does not declare', () => {
        const vin = vertexInput([param('position', 'vec3f', [location(0)])]);
        expect(() => vertexLayout(vin, { attributes: { 7: { slot: 1 } } })).toThrow(
            /@location\(7\), which is not a @location leaf/
        );
    });
});

describe('vertexLayout — stable across repeated generation', () => {
    it('yields an equal layout on every call, even after the interface is reused for entries', () => {
        const vin = vertexInput([
            VertexIn,
            param('instanceOffset', 'vec3f', [location(2)]),
            param('vertIdx', 'u32', [builtin('vertex_index')]),
        ]);
        const options = { attributes: { 2: { slot: 1, stepMode: 'instance' as const } } };

        // Reuse the interface for multiple entry functions before/between layout calls.
        vin.entry('vs_a', () => 'return vec4f(0.0, 0.0, 0.0, 1.0);', returns('vec4f', [builtin('position')]));
        const first = vertexLayout(vin, options);
        vin.entry('vs_b', () => 'return vec4f(1.0, 1.0, 1.0, 1.0);', returns('vec4f', [builtin('position')]));
        const second = vertexLayout(vin, options);
        const third = vertexLayout(vin, options);

        expect(second).toEqual(first);
        expect(third).toEqual(first);
        // No accumulation: attribute and buffer-entry counts stay fixed.
        expect(third.attributes).toHaveLength(3);
        expect(third.buffers).toHaveLength(2);
        expect(third.buffers[0]?.attributes).toHaveLength(2);
        expect(third.buffers[1]?.attributes).toHaveLength(1);
        // Results are fresh objects — callers cannot mutate shared state.
        expect(third.buffers).not.toBe(first.buffers);
        expect(third.attributes).not.toBe(first.attributes);
    });
});
