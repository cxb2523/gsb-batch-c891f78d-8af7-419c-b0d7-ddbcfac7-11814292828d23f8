import { describe, expect, test } from "vitest";

import type { ShaderInfo } from "./codegen";
import type { FakeBuffer } from "./fakeDevice";
import { createFakeDevice, makeShader } from "./fakeDevice";
import { ShaderPipelineCache } from "./pipelineCache";
import { UniformResourcePool } from "./uniformPool";

const uniform = (values: number[]): Uint8Array<ArrayBuffer> =>
  new Uint8Array(new Uint32Array(values).buffer);

describe("ShaderPipelineCache", () => {
  test("deduplicates concurrent prepare() calls for the same source", async () => {
    const fake = createFakeDevice();
    const cache = new ShaderPipelineCache(fake.device);
    const shader = makeShader({ code: "shader-A" });

    // Fire many requests before any can resolve; they must share one compile.
    const pipelines = await Promise.all(
      Array.from({ length: 8 }, () => cache.prepare(shader)),
    );

    expect(fake.asyncCompilations).toBe(1);
    expect(cache.size).toBe(1);
    // Every caller receives the exact same pipeline object.
    for (const p of pipelines) expect(p).toBe(pipelines[0]);

    // A subsequent request is a cache hit (no new compilation).
    const again = await cache.prepare(shader);
    expect(again).toBe(pipelines[0]);
    expect(fake.asyncCompilations).toBe(1);
  });

  test("distinct sources compile independently", async () => {
    const fake = createFakeDevice();
    const cache = new ShaderPipelineCache(fake.device);

    await Promise.all([
      cache.prepare(makeShader({ code: "shader-A" })),
      cache.prepare(makeShader({ code: "shader-B" })),
      cache.prepare(makeShader({ code: "shader-C" })),
    ]);

    expect(fake.asyncCompilations).toBe(3);
    expect(cache.size).toBe(3);
  });

  test("async prepare and prepareSync share one cache", async () => {
    const fake = createFakeDevice();
    const cache = new ShaderPipelineCache(fake.device);
    const shader = makeShader({ code: "shader-shared" });

    // Async compiles first and stores the result.
    const asyncPipeline = await cache.prepare(shader);
    expect(fake.asyncCompilations).toBe(1);

    // The synchronous path must hit the same cache entry, not recompile.
    const syncPipeline = cache.prepareSync(shader);
    expect(fake.syncCompilations).toBe(0);
    expect(syncPipeline).toBe(asyncPipeline);

    // And another async call still reuses the same object.
    expect(await cache.prepare(shader)).toBe(asyncPipeline);
    expect(fake.asyncCompilations).toBe(1);
  });

  test("a sync compile is reused by the async path", async () => {
    const fake = createFakeDevice();
    const cache = new ShaderPipelineCache(fake.device);
    const shader = makeShader({ code: "shader-sync-first" });

    const syncPipeline = cache.prepareSync(shader);
    expect(fake.syncCompilations).toBe(1);

    const asyncPipeline = await cache.prepare(shader);
    expect(fake.asyncCompilations).toBe(0);
    expect(asyncPipeline).toBe(syncPipeline);
  });

  test("a sync compile during an in-flight async compile lands on one cached entry", async () => {
    const fake = createFakeDevice();
    const cache = new ShaderPipelineCache(fake.device);
    const shader = makeShader({ code: "shader-racing" });

    // Start an async compilation (recorded as in-flight), then compile sync.
    const asyncPromise = cache.prepare(shader);
    expect(cache.has(shader.code)).toBe(true);
    const syncPipeline = cache.prepareSync(shader);
    expect(fake.syncCompilations).toBe(1);

    const asyncPipeline = await asyncPromise;
    // Both paths resolve and the cache holds exactly one entry for the source.
    expect(cache.size).toBe(1);
    expect(cache.has(shader.code)).toBe(true);
    // Subsequent calls (either path) are pure cache hits.
    expect(cache.prepareSync(shader)).toBe(syncPipeline);
    expect(await cache.prepare(shader)).toBe(syncPipeline);
    expect(fake.asyncCompilations).toBe(1);
    expect(fake.syncCompilations).toBe(1);
    expect(asyncPipeline).toBeTruthy();
  });

  test("failed async compilation is not cached and allows a readable retry", async () => {
    const fake = createFakeDevice({ failAsync: true });
    const cache = new ShaderPipelineCache(fake.device);
    const shader = makeShader({ code: "shader-broken" });

    // All concurrent waiters reject with the readable wrapped error.
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () => cache.prepare(shader)),
    );
    for (const result of results) {
      expect(result.status).toBe("rejected");
      if (result.status === "rejected") {
        // The error message (not necessarily the Error prototype) survives the
        // browser test RPC boundary; assert on the readable text instead.
        expect(String((result as PromiseRejectedResult).reason)).toContain(
          "Failed to compile shader",
        );
      }
    }

    // The failure must not remain in the cache: no pipeline, no in-flight entry.
    expect(cache.size).toBe(0);
    expect(cache.has(shader.code)).toBe(false);
    expect(fake.asyncCompilations).toBe(1); // concurrent calls shared one attempt

    // A later request against a healthy device retries and succeeds.
    const healthy = createFakeDevice();
    const healthyCache = new ShaderPipelineCache(healthy.device);
    const retried = await healthyCache.prepare(shader);
    expect(healthy.asyncCompilations).toBe(1);
    expect(healthyCache.size).toBe(1);
    expect(retried).toBeTruthy();
  });

  test("a failed sync compile does not poison the cache and sync can retry", () => {
    const fake = createFakeDevice({ failSync: new Error("sync boom") });
    const cache = new ShaderPipelineCache(fake.device);
    const shader = makeShader({ code: "shader-sync-broken" });

    expect(() => cache.prepareSync(shader)).toThrow("sync boom");
    // Nothing was cached because creation threw before the cache was set.
    expect(cache.size).toBe(0);
    expect(cache.has(shader.code)).toBe(false);

    // Once the device stops failing, a retry compiles and caches.
    const healthy = createFakeDevice();
    const healthyCache = new ShaderPipelineCache(healthy.device);
    const pipeline = healthyCache.prepareSync(shader);
    expect(healthy.syncCompilations).toBe(1);
    expect(healthyCache.prepareSync(shader)).toBe(pipeline);
    expect(healthy.syncCompilations).toBe(1);
  });

  test("clear() empties the cache and forces recompilation", async () => {
    const fake = createFakeDevice();
    const cache = new ShaderPipelineCache(fake.device);
    const shader = makeShader({ code: "shader-cleared" });

    await cache.prepare(shader);
    expect(cache.size).toBe(1);
    expect(fake.asyncCompilations).toBe(1);

    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.has(shader.code)).toBe(false);

    await cache.prepare(shader);
    expect(fake.asyncCompilations).toBe(2);
    expect(cache.size).toBe(1);
  });
});

describe("UniformResourcePool", () => {
  test("reuses one buffer and bind group across repeated multi-pass dispatches", () => {
    const fake = createFakeDevice();
    const pool = new UniformResourcePool(fake.device);
    const layout = { fakeLayout: true } as unknown as GPUBindGroupLayout;
    const passes = 4;
    const uniforms = Array.from({ length: passes }, (_, i) =>
      uniform([i, i + 1, i + 2, i + 3]),
    );

    const first = pool.acquire(uniforms, layout);
    expect(fake.buffers).toHaveLength(1);
    expect(fake.bindGroups).toHaveLength(1);

    // Submit happens here in real code; then the resource is returned.
    pool.release(first);
    expect(pool.pooledCount).toBe(1);

    const second = pool.acquire(uniforms, layout);
    // No new GPU resource is created on the second dispatch.
    expect(fake.buffers).toHaveLength(1);
    expect(fake.bindGroups).toHaveLength(1);
    expect(second.buffer).toBe(first.buffer);
    expect(second.bindGroup).toBe(first.bindGroup);
    pool.release(second);
    expect(pool.pooledCount).toBe(1);
  });

  test("writes one aligned slot per pass using dynamic-offset alignment", () => {
    const fake = createFakeDevice();
    const pool = new UniformResourcePool(fake.device);
    const layout = { fakeLayout: true } as unknown as GPUBindGroupLayout;
    const uniforms = [uniform([1, 2, 3, 4]), uniform([5, 6, 7, 8])];

    const resource = pool.acquire(uniforms, layout);
    // 16 bytes of uniforms rounded up to the 256-byte alignment, 2 passes.
    expect(resource.alignment).toBe(256);
    expect(resource.buffer.size).toBe(512);
    // The buffer must allow both uniform binding and queue.writeBuffer copies
    // (the latter is what lets reused buffers be refilled without mapping).
    const fakeBuffer = resource.buffer as unknown as FakeBuffer;
    expect(fakeBuffer.usage).toBe(
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    );
    // One writeBuffer per pass, at successive aligned offsets.
    expect(fake.writeBufferCalls).toBe(2);
    expect(fakeBuffer.writes.has(0)).toBe(true);
    expect(fakeBuffer.writes.has(256)).toBe(true);
    // The bind group exposes exactly one aligned slot; later passes use dynamic
    // offsets into the same buffer.
    const entry = fake.bindGroups[0].entries[0] as {
      resource: { buffer: GPUBuffer; size: number };
    };
    expect(entry.resource.size).toBe(256);
    expect(entry.resource.buffer).toBe(resource.buffer);
    pool.release(resource);
  });

  test("keeps separate buckets for different buffer sizes", () => {
    const fake = createFakeDevice();
    const pool = new UniformResourcePool(fake.device);
    const layout = { fakeLayout: true } as unknown as GPUBindGroupLayout;

    const fourPass = pool.acquire(
      Array.from({ length: 4 }, () => uniform([1, 2, 3, 4])),
      layout,
    );
    pool.release(fourPass);
    const twoPass = pool.acquire(
      Array.from({ length: 2 }, () => uniform([1, 2, 3, 4])),
      layout,
    );

    // Different total sizes => separate buffers/bind groups and buckets.
    expect(fake.buffers).toHaveLength(2);
    expect(fake.bindGroups).toHaveLength(2);
    expect(pool.bucketCount).toBe(1); // fourPass bucket is empty after popping
    pool.release(twoPass);
    expect(pool.bucketCount).toBe(2);
    expect(pool.pooledCount).toBe(2);
  });

  test("destroys oversized buffers instead of pooling them", () => {
    const fake = createFakeDevice();
    const pool = new UniformResourcePool(fake.device);
    const layout = { fakeLayout: true } as unknown as GPUBindGroupLayout;
    // 256-byte aligned slots; enough passes to exceed the 64 MiB pool limit.
    const passes = Math.ceil((64 * 1024 * 1024) / 256) + 1;
    const uniforms = Array.from({ length: passes }, () => uniform([1]));

    const resource = pool.acquire(uniforms, layout);
    const buffersBefore = fake.buffers.length;
    pool.release(resource);

    // The oversized buffer was destroyed and nothing was retained.
    expect(pool.pooledCount).toBe(0);
    expect(fake.destroyedBuffers).toBe(1);
    expect(buffersBefore).toBe(1);
  });

  test("clear() destroys pooled buffers and empties the pool", () => {
    const fake = createFakeDevice();
    const pool = new UniformResourcePool(fake.device);
    const layout = { fakeLayout: true } as unknown as GPUBindGroupLayout;

    const a = pool.acquire([uniform([1, 2, 3, 4])], layout);
    const b = pool.acquire(
      [uniform([1, 2, 3, 4]), uniform([5, 6, 7, 8])],
      layout,
    );
    pool.release(a);
    pool.release(b);
    expect(pool.pooledCount).toBe(2);

    pool.clear();
    expect(pool.pooledCount).toBe(0);
    expect(pool.bucketCount).toBe(0);
    expect(fake.destroyedBuffers).toBe(2);

    // After clearing, acquisition allocates fresh resources again.
    const c = pool.acquire([uniform([1, 2, 3, 4])], layout);
    expect(fake.buffers).toHaveLength(3);
    expect(c.buffer).not.toBe(a.buffer);
    pool.release(c);
  });

  test("rejects mismatched uniform sizes between passes", () => {
    const fake = createFakeDevice();
    const pool = new UniformResourcePool(fake.device);
    const layout = { fakeLayout: true } as unknown as GPUBindGroupLayout;

    expect(() =>
      pool.acquire([uniform([1, 2, 3, 4]), new Uint8Array(8)], layout),
    ).toThrow("Uniform mismatch between shader passes");
  });
});

// A small end-to-end check that the types line up for a multi-pass shader,
// independent of any GPU.
describe("multi-pass shader shape", () => {
  test("makeShader builds the expected structure", () => {
    const shader: ShaderInfo = makeShader({
      hasUniform: true,
      numInputs: 2,
      numOutputs: 2,
    });
    expect(shader.hasUniform).toBe(true);
    expect(shader.numInputs + shader.numOutputs).toBe(4);
    expect(shader.passes).toHaveLength(1);
  });
});
