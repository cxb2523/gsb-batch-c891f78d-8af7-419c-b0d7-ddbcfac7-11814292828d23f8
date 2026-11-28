import type { VertexAttribute, VertexBufferLayout, VertexFormat, VertexStepMode } from '../foundation';
import { defaultVertexFormat, VERTEX_FORMAT_INFO } from './vertex-format';
import type { VertexInputAttribute, VertexInputInterface } from './vertex-interface';

/** Per-attribute layout overrides, keyed by the leaf's `@location` (locations are guaranteed unique
 *  by `vertexInput`, so they — not names — are the unambiguous key). */
export interface VertexAttributeLayoutOptions {
    /** Buffer slot this attribute is read from. Defaults to `0`. */
    readonly slot?: number;
    /** `vertex` (per-vertex, the default) or `instance` (per-instance). All attributes sharing a
     *  slot must agree on one step mode. */
    readonly stepMode?: VertexStepMode;
    /** Explicit `GPUVertexFormat`. Defaults to the natural format for the leaf's WGSL type
     *  (`vec3f → float32x3`); required when no natural format exists (e.g. `vec3h`). The format's
     *  shader-visible type must match the leaf's declared WGSL type. */
    readonly format?: VertexFormat;
}

/** Options for `vertexLayout`. */
export interface VertexLayoutOptions {
    /** Per-attribute overrides keyed by `@location` number. */
    readonly attributes?: Readonly<Record<number, VertexAttributeLayoutOptions>>;
}

/** One laid-out attribute: which slot it lives in, its wire format, and its byte offset within
 *  one stride of that slot's buffer — everything a caller needs to pack vertex data. */
export interface VertexLayoutAttribute {
    readonly name: string;
    /** Source struct name when the leaf came from a struct member; omitted for loose params. */
    readonly struct?: string;
    readonly slot: number;
    readonly shaderLocation: number;
    readonly format: VertexFormat;
    /** Byte offset of this attribute within one stride of its slot's buffer. */
    readonly offset: number;
    readonly wgslType: string;
}

/** One buffer slot's layout — a `GPUVertexBufferLayout` plus the slot index it belongs at. */
export interface VertexBufferSlotLayout extends VertexBufferLayout {
    readonly slot: number;
    readonly stepMode: VertexStepMode;
}

/** The buffer-side counterpart of a `VertexInputInterface`, ready for `createRenderPipeline`. */
export interface VertexLayout {
    /** Indexed by buffer slot (unused slots are `null`, which WebGPU permits) — assign directly
     *  to `vertex.buffers` in a render-pipeline descriptor. */
    readonly buffers: readonly (VertexBufferLayout | null)[];
    /** The same layouts as a dense list with explicit slot indices, in ascending slot order. */
    readonly slots: readonly VertexBufferSlotLayout[];
    /** Every `@location` attribute in interface declaration order, with its slot and byte offset. */
    readonly attributes: readonly VertexLayoutAttribute[];
}

// ---- internals ------------------------------------------------------------------------------

interface SlotAccumulator {
    stepMode: VertexStepMode | undefined;
    nextOffset: number;
    items: { attr: VertexInputAttribute; format: VertexFormat; offset: number }[];
}

// ---- builder --------------------------------------------------------------------------------

/**
 * Derive the `vertex.buffers` layout for a validated vertex input interface. Every `@location`
 * leaf is assigned to a buffer slot (default `0`) with a `GPUVertexFormat` (default: the natural
 * format for its WGSL type); `@builtin` leaves are driver-generated and never enter the layout.
 * Attributes are laid out in interface declaration order, offsets accumulating contiguously within
 * each slot, and the result is a pure function of `(vin, options)` — no state is shared between
 * calls, so reusing one interface for many entry functions yields a stable layout every time.
 *
 * Throws one aggregated error listing every problem found: unmappable WGSL types, format/type
 * mismatches, misaligned offsets, strides that aren't a multiple of 4, conflicting step modes
 * within a slot, or overrides targeting locations the interface doesn't declare.
 */
export function vertexLayout(vin: VertexInputInterface, options: VertexLayoutOptions = {}): VertexLayout {
    const overrides = options.attributes ?? {};
    const errors: string[] = [];

    const knownLocations = new Map(vin.attributes.map((a) => [a.location, a.name] as const));
    for (const key of Object.keys(overrides)) {
        if (!knownLocations.has(Number(key))) {
            errors.push(`layout override targets @location(${key}), which is not a @location leaf of this interface.`);
        }
    }

    const bySlot = new Map<number, SlotAccumulator>();
    const attributes: VertexLayoutAttribute[] = [];

    for (const attr of vin.attributes) {
        const ov = overrides[attr.location];
        const slot = ov?.slot ?? 0;
        if (!Number.isInteger(slot) || slot < 0) {
            errors.push(`'${attr.name}': slot must be a non-negative integer, got ${String(slot)}.`);
            continue;
        }
        const format = ov?.format ?? defaultVertexFormat(attr.wgslType);
        if (format === undefined) {
            errors.push(
                `'${attr.name}': WGSL type '${attr.wgslType}' has no natural GPUVertexFormat — ` +
                    `declare one explicitly (e.g. via attributes: { ${attr.location}: { format: ... } }).`
            );
            continue;
        }
        const info = VERTEX_FORMAT_INFO[format];
        if (info.wgslType !== attr.wgslType) {
            errors.push(
                `'${attr.name}': format '${format}' is shader-visible as '${info.wgslType}', ` +
                    `but the interface declares '${attr.wgslType}'.`
            );
            continue;
        }
        const stepMode = ov?.stepMode ?? 'vertex';
        let acc = bySlot.get(slot);
        if (acc === undefined) {
            acc = { stepMode: undefined, nextOffset: 0, items: [] };
            bySlot.set(slot, acc);
        }
        if (acc.stepMode === undefined) {
            acc.stepMode = stepMode;
        } else if (acc.stepMode !== stepMode) {
            errors.push(
                `slot ${slot}: '${attr.name}' requests stepMode '${stepMode}' but the slot is already ` +
                    `'${acc.stepMode}' — all attributes in one slot must share a stepMode.`
            );
            continue;
        }
        const offset = acc.nextOffset;
        if (offset % info.alignment !== 0) {
            errors.push(
                `slot ${slot}: '${attr.name}' lands at offset ${offset}, which is not a multiple of ` +
                    `${info.alignment} (the alignment of '${format}') — reorder or repack the slot's attributes.`
            );
            continue;
        }
        acc.nextOffset += info.byteSize;
        acc.items.push({ attr, format, offset });
        attributes.push({
            name: attr.name,
            ...(attr.struct !== undefined && { struct: attr.struct }),
            slot,
            shaderLocation: attr.location,
            format,
            offset,
            wgslType: attr.wgslType,
        });
    }

    const slots: VertexBufferSlotLayout[] = [...bySlot.entries()]
        .sort(([a], [b]) => a - b)
        .map(([slot, acc]) => {
            if (acc.nextOffset % 4 !== 0) {
                errors.push(
                    `slot ${slot}: arrayStride would be ${acc.nextOffset}, which is not a multiple of 4 ` +
                        `— the slot's formats do not pack to a valid stride.`
                );
            }
            return {
                slot,
                arrayStride: acc.nextOffset,
                stepMode: acc.stepMode ?? 'vertex',
                attributes: acc.items.map(({ attr, format, offset }): VertexAttribute => ({
                    format,
                    offset,
                    shaderLocation: attr.location,
                })),
            };
        });

    if (errors.length > 0) {
        throw new Error(`vertexLayout: invalid vertex buffer layout:\n  - ${errors.join('\n  - ')}`);
    }

    const maxSlot = slots.length > 0 ? slots[slots.length - 1].slot : -1;
    const buffers: (VertexBufferLayout | null)[] = Array.from({ length: maxSlot + 1 }, (_, slot) => {
        const s = slots.find((c) => c.slot === slot);
        return s === undefined ? null : { arrayStride: s.arrayStride, stepMode: s.stepMode, attributes: s.attributes };
    });

    return { buffers, slots, attributes };
}
