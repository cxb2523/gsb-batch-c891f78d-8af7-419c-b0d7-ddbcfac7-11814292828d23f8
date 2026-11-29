// Integration tests for WebGPUBackend resource management, driven entirely by
// an in-memory fake GPUDevice so they run without a physical GPU. They verify
// pipeline cache sharing through the public prepare API and that the uniform
// buffers/bind groups created for multi-pass dispatches are pooled rather than
// leaked.

import { describe, expect, test } from "vitest";

import { Executable } from "../../backend";
import { WebGPUBackend } from "../webgpu";
import type { ShaderInfo } from "./codegen";
import { createFakeDevice, type FakeDevice } from "./fakeDevice";

/** A multi-pass, uniform-backed shader like the sort/Cholesky/FFT routines. */
function multiPassShader(passCount: number): ShaderInfo {
  const uniform = (i: number) =>
    new Uint8Array(new Uint32Array([i, i + 1, i + 2, i + 3]).buffer);
  return {
    code: "@compute @workgroup_size(1) fn main() {}",
    numInputs: 1,
    numOutputs: 1,
    hasUniform: true,
    passes: Array.from({ length: passCount }, (_, i) => ({
      grid: [1, 1] as [number, number],
      uniform: uniform(i),
    })),
  };
}

function makeExecutable(shader: ShaderInfo, pipeline: GPUComputePipeline) {
  return new Executable(
    // A placeholder source; dispatch only reads it for tracing metadata.
    {} as never,
    [{ ...shader, pipeline }],
  );
}

describe("WebGPUBackend with a fake device", () => {
  test("multi-pass dispatch pools its uniform buffer and bind group", () => {
    const fake = createFakeDevice();
    const backend = new WebGPUBackend(fake.device);
    const shader = multiPassShader(4);
    const pipeline = backend.pipelines.prepareSync(shader);
    const exe = makeExecutable(shader, pipeline);

    const input = backend.malloc(16);
    const output = backend.malloc(16);

    const uniformBuffersAtStart = fake.buffers.length;
    try {
      // First dispatch creates one uniform buffer + one uniform bind group.
      backend.dispatch(exe, [input], [output]);
      const createdByFirstDispatch =
        fake.buffers.length - uniformBuffersAtStart;
      expect(createdByFirstDispatch).toBe(1);
      expect(backend.uniformPool.pooledCount).toBe(1);

      // Repeated dispatches reuse the pooled resource: no resident growth.
      for (let i = 0; i < 10; i++) {
        backend.dispatch(exe, [input], [output]);
        expect(fake.buffers.length - uniformBuffersAtStart).toBe(1);
      }
      expect(backend.uniformPool.pooledCount).toBe(1);
      expect(fake.submitted).toBe(11);
    } finally {
      backend.decRef(input);
      backend.decRef(output);
    }
  });

  test("different multi-pass routines keep distinct pooled uniform resources", () => {
    const fake = createFakeDevice();
    const backend = new WebGPUBackend(fake.device);
    const shortShader = multiPassShader(2);
    const longShader = multiPassShader(8); // different total uniform buffer size
    const shortExe = makeExecutable(
      shortShader,
      backend.pipelines.prepareSync(shortShader),
    );
    const longExe = makeExecutable(
      longShader,
      backend.pipelines.prepareSync(longShader),
    );

    const input = backend.malloc(16);
    const output = backend.malloc(16);
    try {
      backend.dispatch(shortExe, [input], [output]);
      backend.dispatch(longExe, [input], [output]);
      // Two distinct uniform resources, one per buffer-size bucket.
      expect(backend.uniformPool.bucketCount).toBe(2);
      expect(backend.uniformPool.pooledCount).toBe(2);
      const buffersAfterWarmup = fake.buffers.length;

      // Repeated dispatches of both reuse their pooled resources.
      for (let i = 0; i < 5; i++) {
        backend.dispatch(shortExe, [input], [output]);
        backend.dispatch(longExe, [input], [output]);
      }
      expect(fake.buffers.length).toBe(buffersAfterWarmup);
      expect(backend.uniformPool.pooledCount).toBe(2);
    } finally {
      backend.decRef(input);
      backend.decRef(output);
    }
  });

  test("sync and async prepare share the same compiled pipeline", async () => {
    const fake = createFakeDevice();
    const backend = new WebGPUBackend(fake.device);
    const shader = multiPassShader(3);

    const syncPipeline = backend.pipelines.prepareSync(shader);
    expect(fake.syncCompilations).toBe(1);

    const asyncPipeline = await backend.pipelines.prepare(shader);
    expect(fake.asyncCompilations).toBe(0);
    expect(asyncPipeline).toBe(syncPipeline);
    expect(backend.pipelines.size).toBe(1);
  });

  test("clearCaches drops pipelines and pooled uniform resources", () => {
    const fake = createFakeDevice();
    const backend = new WebGPUBackend(fake.device);
    const shader = multiPassShader(2);
    const pipeline = backend.pipelines.prepareSync(shader);
    const exe = makeExecutable(shader, pipeline);

    const input = backend.malloc(16);
    const output = backend.malloc(16);
    try {
      backend.dispatch(exe, [input], [output]);
      expect(backend.pipelines.size).toBe(1);
      expect(backend.uniformPool.pooledCount).toBe(1);
      const buffersBeforeClear = fake.buffers.length;
      const destroyedBeforeClear = fake.destroyedBuffers;

      backend.clearCaches();

      expect(backend.pipelines.size).toBe(0);
      expect(backend.uniformPool.pooledCount).toBe(0);
      // The pooled uniform buffer was destroyed.
      expect(fake.destroyedBuffers - destroyedBeforeClear).toBe(1);
      expect(buffersBeforeClear).toBe(fake.buffers.length);

      // Preparing again recompiles from scratch.
      const recompiled = backend.pipelines.prepareSync(shader);
      expect(fake.syncCompilations).toBe(2);
      expect(recompiled).not.toBe(pipeline);
      expect(backend.pipelines.size).toBe(1);
    } finally {
      backend.decRef(input);
      backend.decRef(output);
    }
  });

  test("dispatch still returns its uniform resource when a pass throws", () => {
    const fake: FakeDevice = createFakeDevice();
    const backend = new WebGPUBackend(fake.device);
    const shader = multiPassShader(2);
    const pipeline = backend.pipelines.prepareSync(shader);
    const exe = makeExecutable(shader, pipeline);

    // Sabotage the compute pass so dispatch throws mid-way.
    const originalEncoder = fake.device.createCommandEncoder;
    fake.device.createCommandEncoder = (() => ({
      clearBuffer: () => {},
      beginComputePass: () => {
        throw new Error("pass failure");
      },
      finish: () => ({}) as GPUCommandBuffer,
    })) as never;

    const input = backend.malloc(16);
    const output = backend.malloc(16);
    try {
      expect(() => backend.dispatch(exe, [input], [output])).toThrow(
        "pass failure",
      );
      // The acquired uniform resource must still be returned to the pool.
      expect(backend.uniformPool.pooledCount).toBe(1);
    } finally {
      backend.decRef(input);
      backend.decRef(output);
      fake.device.createCommandEncoder = originalEncoder;
    }
  });
});
