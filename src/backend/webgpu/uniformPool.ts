import { DEBUG } from "../../utils";

const MAX_REUSABLE_BUFFER_BYTES = 64 * 1024 * 1024;
const MAX_REUSABLE_BUFFERS_PER_SIZE = 64;

/**
 * A pooled uniform buffer together with the bind group that references it.
 *
 * Both are created per multi-pass dispatch and only needed until the command
 * buffer has been submitted. They are pooled as a unit: a bind group is tied to
 * the buffer it was created with, so reusing the buffer also means reusing its
 * bind group.
 */
export interface UniformResource {
  buffer: GPUBuffer;
  bindGroup: GPUBindGroup;
  /** Per-pass byte stride (uniform offset alignment for this buffer). */
  alignment: number;
}

/**
 * Pools the temporary uniform buffers/bind groups used by multi-pass routines
 * (sort, Cholesky, FFT, ...).
 *
 * Without pooling, every dispatch allocates a fresh uniform buffer plus bind
 * group and leaves them resident until the browser reclaims them. Pooling keeps
 * a small set of same-sized buffers and hands them back out on later
 * dispatches, so steady-state memory does not grow with the number of
 * dispatches.
 */
export class UniformResourcePool {
  /** Buckets keyed by total buffer size, tracking the usable alignment. */
  readonly #buckets = new Map<
    number,
    { resources: UniformResource[]; alignment: number }
  >();

  constructor(readonly device: GPUDevice) {}

  /** Number of pooled uniform resources (buffers + bind groups). */
  get pooledCount(): number {
    let total = 0;
    for (const bucket of this.#buckets.values())
      total += bucket.resources.length;
    return total;
  }

  /** Number of distinct buffer-size buckets currently held. */
  get bucketCount(): number {
    return this.#buckets.size;
  }

  /**
   * Acquire a uniform resource holding one aligned slot per pass.
   *
   * The per-pass uniform values are written into the (reused or freshly
   * created) buffer immediately via `queue.writeBuffer`, so the resource is
   * ready to bind without any mapping. The bind group's binding covers exactly
   * one aligned slot; passes address later slots through dynamic offsets.
   */
  acquire(
    uniforms: Uint8Array<ArrayBuffer>[],
    layout: GPUBindGroupLayout,
  ): UniformResource {
    for (const buf of uniforms) {
      if (
        !buf ||
        buf.byteLength === 0 ||
        buf.byteLength !== uniforms[0].byteLength
      ) {
        throw new Error("webgpu: Uniform mismatch between shader passes");
      }
    }
    const uniformBytes = uniforms[0].byteLength;
    const minAlign = this.device.limits.minUniformBufferOffsetAlignment;
    const alignment = Math.ceil(uniformBytes / minAlign) * minAlign;
    const size = alignment * uniforms.length;

    const bucket = this.#buckets.get(size);
    // A bucket only holds resources with one alignment; since
    // size = alignment * passCount, a matching size always implies a matching
    // alignment, but check explicitly to keep the invariant obvious.
    const reusable =
      bucket && bucket.alignment >= alignment
        ? bucket.resources.pop()
        : undefined;
    if (bucket && bucket.resources.length === 0) this.#buckets.delete(size);

    const resource = reusable ?? this.#create(size, alignment, layout);

    // Pack each pass's uniforms at its aligned offset. Reused buffers simply
    // overwrite their previous contents.
    for (let i = 0; i < uniforms.length; i++) {
      this.device.queue.writeBuffer(
        resource.buffer,
        i * alignment,
        uniforms[i],
      );
    }
    return resource;
  }

  #create(
    size: number,
    alignment: number,
    layout: GPUBindGroupLayout,
  ): UniformResource {
    if (DEBUG >= 3) {
      console.info(`webgpu: allocating uniform buffer of ${size} bytes`);
    }
    const buffer = this.device.createBuffer({
      size,
      // COPY_DST is required because each dispatch fills the (possibly reused)
      // buffer through queue.writeBuffer rather than mapped-at-creation.
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const bindGroup = this.device.createBindGroup({
      layout,
      entries: [{ binding: 0, resource: { buffer, size: alignment } }],
    });
    return { buffer, bindGroup, alignment };
  }

  /**
   * Return a uniform resource to the pool after the command buffer referencing
   * it has been submitted. Oversized buffers are destroyed instead of pooled.
   */
  release(resource: UniformResource): void {
    const size = resource.buffer.size;
    if (size > MAX_REUSABLE_BUFFER_BYTES) {
      resource.buffer.destroy();
      return;
    }
    const bucket = this.#buckets.get(size);
    if (!bucket) {
      this.#buckets.set(size, {
        resources: [resource],
        alignment: resource.alignment,
      });
      return;
    }
    if (bucket.resources.length >= MAX_REUSABLE_BUFFERS_PER_SIZE) {
      resource.buffer.destroy();
      return;
    }
    bucket.resources.push(resource);
  }

  /** Destroy every pooled buffer and empty the pool. */
  clear(): void {
    for (const bucket of this.#buckets.values()) {
      for (const resource of bucket.resources) resource.buffer.destroy();
    }
    this.#buckets.clear();
  }
}
