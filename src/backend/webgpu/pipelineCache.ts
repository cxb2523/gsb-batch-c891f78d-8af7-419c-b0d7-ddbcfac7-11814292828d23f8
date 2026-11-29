import type { ShaderInfo } from "./codegen";
import { DEBUG, range } from "../../utils";

/**
 * An entry in the shader pipeline cache.
 *
 * - A resolved pipeline can be reused directly.
 * - An in-progress compilation is shared by every concurrent `prepare()` call
 *   for the same shader source, so the shader is only compiled once.
 * - A failed entry is removed immediately (see `prepare`/`prepareSync`), so the
 *   next request retries compilation instead of replaying the error forever.
 */
type CacheEntry =
  | { kind: "pipeline"; pipeline: GPUComputePipeline }
  | { kind: "in-progress"; promise: Promise<GPUComputePipeline> };

/**
 * A cache for compiled GPU compute pipelines, keyed by the shader source.
 *
 * The same cache backs both async compilation (`prepare`) and synchronous
 * compilation (`prepareSync`): whichever path compiles a shader first stores
 * the result for the other, so a given source is never compiled twice.
 *
 * For async compilation, concurrent requests for the same source share a single
 * in-flight compilation. Failed compilations are never cached, so a later
 * request retries and surfaces a readable error.
 */
export class ShaderPipelineCache {
  readonly cache: Map<string, CacheEntry> = new Map();

  constructor(readonly device: GPUDevice) {}

  /** Number of shader sources currently cached (resolved or compiling). */
  get size(): number {
    return this.cache.size;
  }

  /** Whether a compiled pipeline (or in-flight compilation) is cached. */
  has(code: string): boolean {
    return this.cache.has(code);
  }

  #getLayout(shader: ShaderInfo): GPUPipelineLayout {
    if (
      shader.numInputs + shader.numOutputs >
      this.device.limits.maxStorageBuffersPerShaderStage
    ) {
      // This is a hard limit in WebGPU. All platforms have at least 8 storage
      // buffers per shader stage, and >99% support 10. If you pass more than
      // this many inputs then you risk running into this limit.
      const actual = shader.numInputs + shader.numOutputs;
      const max = this.device.limits.maxStorageBuffersPerShaderStage;
      throw new Error(
        `Too many buffers (${actual}) for WebGPU pipeline (max: ${max})`,
      );
    }
    const bindGroupLayouts: GPUBindGroupLayout[] = [
      this.device.createBindGroupLayout({
        entries: range(shader.numInputs + shader.numOutputs).map((i) => ({
          binding: i,
          visibility: GPUShaderStage.COMPUTE,
          buffer: {
            type: i < shader.numInputs ? "read-only-storage" : "storage",
          },
        })),
      }),
    ];
    if (shader.hasUniform) {
      bindGroupLayouts.push(
        this.device.createBindGroupLayout({
          entries: [
            {
              binding: 0,
              visibility: GPUShaderStage.COMPUTE,
              buffer: { type: "uniform", hasDynamicOffset: true },
            },
          ],
        }),
      );
    }
    return this.device.createPipelineLayout({ bindGroupLayouts });
  }

  /**
   * Compile a pipeline asynchronously, reusing a cached result or an in-flight
   * compilation for the same source.
   *
   * Only one compilation runs for a given source at a time. On failure the
   * entry is evicted and the (readable) error is rethrown, allowing retries.
   */
  async prepare(shader: ShaderInfo): Promise<GPUComputePipeline> {
    const existing = this.cache.get(shader.code);
    if (existing) {
      return existing.kind === "pipeline"
        ? existing.pipeline
        : existing.promise;
    }

    if (DEBUG >= 2) {
      console.info("=========== WebGPU shader ===========\n" + shader.code);
    }

    const promise = this.#compileAsync(shader);
    this.cache.set(shader.code, { kind: "in-progress", promise });
    try {
      const pipeline = await promise;
      // Keep sharing the same entry so every waiter observes one pipeline. A
      // sync compilation may have replaced the entry in the meantime; only
      // overwrite if the entry is still our in-flight promise.
      const current = this.cache.get(shader.code);
      if (
        !current ||
        (current.kind === "in-progress" && current.promise === promise)
      ) {
        this.cache.set(shader.code, { kind: "pipeline", pipeline });
      }
      return pipeline;
    } catch (error) {
      // Never cache a failed compilation; the next request retries.
      const current = this.cache.get(shader.code);
      if (current?.kind === "in-progress" && current.promise === promise) {
        this.cache.delete(shader.code);
      }
      throw error;
    }
  }

  /**
   * Compile a pipeline synchronously, sharing the same cache as the async path.
   *
   * If an async compilation for the source is already in flight this does not
   * wait for it (the caller requires a synchronous result); it compiles the
   * pipeline directly and replaces the entry, since shader compilation is
   * deterministic and idempotent.
   */
  prepareSync(shader: ShaderInfo): GPUComputePipeline {
    const existing = this.cache.get(shader.code);
    if (existing?.kind === "pipeline") return existing.pipeline;

    if (DEBUG >= 2) {
      console.info("=========== WebGPU shader ===========\n" + shader.code);
    }

    const shaderModule = this.device.createShaderModule({ code: shader.code });
    this.device.pushErrorScope("validation");
    const pipeline = this.device.createComputePipeline({
      layout: this.#getLayout(shader),
      compute: {
        module: shaderModule,
        entryPoint: "main",
      },
    });
    this.device.popErrorScope().then(async (scope) => {
      // This happens asynchronously, so we can't throw here. But shader syntax
      // validation errors should never occur in correct code. Any issues here
      // reflect bugs in jax-js.
      if (scope !== null) {
        const emsg = await compileError(shaderModule, scope, shader.code);
        console.error(emsg);
      }
    });
    this.cache.set(shader.code, { kind: "pipeline", pipeline });
    return pipeline;
  }

  async #compileAsync(shader: ShaderInfo): Promise<GPUComputePipeline> {
    const shaderModule = this.device.createShaderModule({ code: shader.code });
    this.device.pushErrorScope("validation");
    try {
      const pipeline = await this.device.createComputePipelineAsync({
        layout: this.#getLayout(shader),
        compute: {
          module: shaderModule,
          entryPoint: "main",
        },
      });
      await this.device.popErrorScope();
      return pipeline;
    } catch (error: unknown) {
      // Pop the validation scope exactly once; the success path already popped
      // it. Surface a readable error including compilation diagnostics.
      const scope = await this.device.popErrorScope();
      const emsg = await compileError(shaderModule, scope, shader.code);
      throw new Error(emsg, { cause: error });
    }
  }

  /** Drop all cached pipelines; the next prepare call recompiles. */
  clear(): void {
    this.cache.clear();
  }
}

/** Gather information about a compilation error and format it. */
async function compileError(
  shaderModule: GPUShaderModule,
  scope: GPUError | null,
  code: string,
): Promise<string> {
  let message = `Failed to compile shader: ${scope ? scope.message : "(no error scope)"}`;
  const info = await shaderModule.getCompilationInfo();
  for (const msg of info.messages) {
    message += `\n  [${msg.type} at ${msg.lineNum}:${msg.linePos}] ${msg.message}`;
  }
  if (code) {
    message += `\n\n${code}`;
  }
  return message;
}
