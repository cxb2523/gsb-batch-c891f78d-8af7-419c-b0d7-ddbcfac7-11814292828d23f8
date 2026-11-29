// Minimal in-memory stand-in for a WebGPU `GPUDevice`, used to exercise the
// pipeline cache and uniform pool without relying on a physical GPU. It records
// calls (compilations, buffer/bind-group creation and destruction) so tests can
// assert on cache hit/miss behavior and resource recycling.

export interface FakeDeviceOptions {
  /**
   * When true, async compilation reports a validation error through the popped
   * error scope (the way a real device surfaces an invalid shader), and
   * `createComputePipelineAsync` rejects.
   */
  failAsync?: boolean;
  /** When set, every synchronous pipeline creation throws this error. */
  failSync?: Error;
}

export interface FakeBuffer {
  readonly size: number;
  readonly usage: number;
  destroyed: boolean;
  /** Last payload written at each offset, for assertions. */
  writes: Map<number, Uint8Array>;
  destroy(): void;
}

export interface FakeBindGroup {
  readonly layout: unknown;
  readonly entries: unknown[];
  destroyed: boolean;
}

export interface FakeDevice {
  device: GPUDevice;
  limits: Record<string, number>;
  // Call counters / recorded state.
  shaderModules: string[];
  asyncCompilations: number;
  syncCompilations: number;
  buffers: FakeBuffer[];
  bindGroups: FakeBindGroup[];
  destroyedBuffers: number;
  writeBufferCalls: number;
  errorScopes: string[];
  popErrorResults: (GPUError | null)[];
  submitted: number;
}

class FakePipeline {
  constructor(readonly code: string) {}
  getBindGroupLayout(_index: number): unknown {
    return { fakeLayout: true, index: _index };
  }
}

class FakeShaderModule {
  constructor(readonly code: string) {}
  async getCompilationInfo(): Promise<GPUCompilationInfo> {
    return { messages: [] } as unknown as GPUCompilationInfo;
  }
}

/** Create a fake GPUDevice with instrumentation for cache/resource tests. */
export function createFakeDevice(options: FakeDeviceOptions = {}): FakeDevice {
  const state: FakeDevice = {
    device: null as unknown as GPUDevice,
    limits: {
      maxStorageBuffersPerShaderStage: 8,
      maxComputeWorkgroupSizeX: 256,
      minUniformBufferOffsetAlignment: 256,
    },
    shaderModules: [],
    asyncCompilations: 0,
    syncCompilations: 0,
    buffers: [],
    bindGroups: [],
    destroyedBuffers: 0,
    writeBufferCalls: 0,
    errorScopes: [],
    popErrorResults: [],
    submitted: 0,
  };

  const createBuffer: GPUDevice["createBuffer"] = (descriptor) => {
    const buffer: FakeBuffer = {
      size: descriptor.size,
      usage: descriptor.usage,
      destroyed: false,
      writes: new Map(),
      destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        state.destroyedBuffers++;
      },
    };
    state.buffers.push(buffer);
    return buffer as unknown as GPUBuffer;
  };

  const createBindGroup: GPUDevice["createBindGroup"] = (descriptor) => {
    const group: FakeBindGroup = {
      layout: descriptor.layout,
      entries: [...descriptor.entries],
      destroyed: false,
    };
    state.bindGroups.push(group);
    return group as unknown as GPUBindGroup;
  };

  const device = {
    limits: state.limits,
    features: { has: () => false },
    queue: {
      writeBuffer(buffer: GPUBuffer, offset: number, data: Uint8Array) {
        const fake = buffer as unknown as FakeBuffer;
        fake.writes.set(offset, new Uint8Array(data));
        state.writeBufferCalls++;
      },
      submit() {
        state.submitted++;
      },
    },
    createBuffer,
    createBindGroup,
    createBindGroupLayout: (() => ({ fakeBindGroupLayout: true })) as never,
    createPipelineLayout: ((descriptor: { bindGroupLayouts: unknown[] }) => ({
      fakePipelineLayout: true,
      layouts: descriptor.bindGroupLayouts,
    })) as never,
    createShaderModule: ((descriptor: { code: string }) => {
      state.shaderModules.push(descriptor.code);
      return new FakeShaderModule(descriptor.code);
    }) as never,
    createComputePipeline: (() => {
      state.syncCompilations++;
      if (options.failSync) throw options.failSync;
      return new FakePipeline(
        state.shaderModules[state.shaderModules.length - 1],
      );
    }) as never,
    createComputePipelineAsync: (async () => {
      state.asyncCompilations++;
      if (options.failAsync) {
        // Mirror a real device: the pipeline call rejects and the popped scope
        // carries the validation message.
        state.popErrorResults.push({
          message: "fake validation error",
        } as unknown as GPUValidationError);
        throw new Error("createComputePipelineAsync rejected");
      }
      return new FakePipeline(
        state.shaderModules[state.shaderModules.length - 1],
      );
    }) as never,
    pushErrorScope: ((kind: string) => {
      state.errorScopes.push(kind);
    }) as never,
    popErrorScope: (async () => {
      return state.popErrorResults.shift() ?? null;
    }) as never,
    createCommandEncoder: (() => {
      const checkOpen = () => {};
      return {
        clearBuffer: checkOpen,
        beginComputePass: () => ({
          setPipeline: checkOpen,
          setBindGroup: checkOpen,
          dispatchWorkgroups: checkOpen,
          end: checkOpen,
        }),
        finish: () => ({ fakeCommandBuffer: true }),
      };
    }) as never,
    addEventListener: (() => {}) as never,
  } as unknown as GPUDevice;

  state.device = device;
  return state;
}

export function makeShader(
  overrides: Partial<{
    code: string;
    numInputs: number;
    numOutputs: number;
    hasUniform: boolean;
  }> = {},
): import("./codegen").ShaderInfo {
  return {
    code: overrides.code ?? "@compute @workgroup_size(1) fn main() {}",
    numInputs: overrides.numInputs ?? 1,
    numOutputs: overrides.numOutputs ?? 1,
    hasUniform: overrides.hasUniform ?? false,
    passes: [{ grid: [1, 1] }],
  };
}
