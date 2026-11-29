import { copyProperties } from "@quick-threejs/utils";
import { Lifecycle, scoped } from "tsyringe";
import { AudioLoader, ImageBitmapLoader, Loader, LoadingManager } from "three";
import { FontLoader } from "three/examples/jsm/Addons";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";

import {
	type LoadedResourcePayload,
	type LoaderResource,
	type LoaderSource
} from "@/common";

type LoaderDynamicConfig = ReturnType<
	typeof copyProperties<
		Loader,
		"crossOrigin" | "requestHeader" | "resourcePath" | "path" | "withCredentials"
	>
>;

interface DracoDecoderDynamicConfig {
	decoderPath: string;
	decoderConfig: any;
	workerLimit: number;
}

@scoped(Lifecycle.ContainerScoped)
export class LoaderService {
	public static readonly DEFAULT_DRACO_DECODER_PATH =
		"https://www.gstatic.com/draco/versioned/decoders/1.5.7/";

	public readonly loadingManager = new LoadingManager();
	public readonly loaders: {
		audio?: AudioLoader;
		draco?: DRACOLoader;
		gltf?: GLTFLoader;
		image?: ImageBitmapLoader;
		video?: LoaderService["videoLoader"];
		font?: FontLoader;
	} = {};

	public sources: LoaderSource[] = [];
	public loadedResources: Record<string, LoaderResource> = {};
	/** @description Loading errors indexed by source name, for diagnosis. */
	public loadErrors: Record<string, unknown> = {};
	public toLoadCount = 0;
	public loadedCount = 0;

	/**
	 * @description Names of the sources already requested for loading.
	 * Prevents settled (or in-flight) sources from being loaded & counted twice
	 * when {@link launchLoad} is called again.
	 */
	private readonly _requestedSourceNames = new Set<string>();

	/** @description The video loader. based on {@link HTMLVideoElement}. */
	private get videoLoader() {
		return {
			load: (
				url: string,
				callback: (texture: HTMLVideoElement) => unknown,
				onError?: (error: unknown) => unknown
			) => {
				const video: HTMLVideoElement | undefined =
					document.createElement("video");
				video.muted = true;
				video.loop = true;
				video.crossOrigin = "anonymous";
				video.controls = false;
				video.playsInline = true;
				video.src = url;
				video.autoplay = true;

				const cleanup = () => {
					video.removeEventListener("canplaythrough", onCanPlayThrough);
					video.removeEventListener("error", onVideoError);
				};
				const onCanPlayThrough = () => {
					callback(video);
					cleanup();
				};
				const onVideoError = () => {
					onError?.(
						video.error ??
							new Error(`Unable to load the video resource: ${url}`)
					);
					cleanup();
				};

				video.addEventListener("canplaythrough", onCanPlayThrough);
				video.addEventListener("error", onVideoError);
			}
		};
	}

	private _initLoaders() {
		this.loaders.draco = new DRACOLoader(this.loadingManager);
		this.loaders.audio = new AudioLoader(this.loadingManager);
		this.loaders.font = new FontLoader(this.loadingManager);
		this.loaders.gltf = new GLTFLoader(this.loadingManager);
		this.loaders.image = new ImageBitmapLoader(this.loadingManager);
		this.loaders.video = this.videoLoader;
	}

	public _initSources(sources: LoaderSource[]) {
		this.sources = sources;
		this.toLoadCount = this.sources.length;
		this.loadedCount = 0;
		this.loadedResources = {};
		this.loadErrors = {};
		this._requestedSourceNames.clear();
	}

	public init(sources: LoaderSource[] = []) {
		this._initLoaders();
		this._initSources(sources);
	}

	public setDracoDecoder(dracoDecoderPath?: string) {
		if (!this.loaders.draco) return;

		this.loaders.draco.setDecoderPath(
			dracoDecoderPath ?? LoaderService.DEFAULT_DRACO_DECODER_PATH
		);
		this.loaders.gltf?.setDRACOLoader(this.loaders.draco);
	}

	public handleLoad({
		source,
		resource,
		error,
		toLoadCount,
		loadedCount
	}: LoadedResourcePayload) {
		if (resource) this.loadedResources[source.name] = resource;
		if (error !== undefined) this.loadErrors[source.name] = error;

		this.loadedCount = loadedCount;
		this.toLoadCount = toLoadCount;
	}

	private _applyDynamicConfig(source: LoaderSource) {
		const loader = this.loaders[source.type];
		const options = source.options || {};

		if (!(loader instanceof Loader)) return undefined;

		const loaderConfig: LoaderDynamicConfig = copyProperties(loader, [
			"crossOrigin",
			"requestHeader",
			"resourcePath",
			"path",
			"withCredentials"
		]);

		if (options.crossOrigin) loader.setCrossOrigin(options.crossOrigin);
		if (options.requestHeader) loader.setRequestHeader(options.requestHeader);
		if (options.resourcePath) loader.setResourcePath(options.resourcePath);
		if (options.path) loader.setPath(options.path);
		if (options.withCredentials)
			loader.setWithCredentials(options.withCredentials);

		return loaderConfig;
	}

	private _resetDynamicConfig(
		source: LoaderSource,
		loaderConfig?: LoaderDynamicConfig
	) {
		const loader = this.loaders[source.type];
		const options = source.options || {};

		if (!(loader instanceof Loader) || !loaderConfig) return;

		if (options.crossOrigin) loader.setCrossOrigin(loaderConfig.crossOrigin);
		if (options.requestHeader)
			loader.setRequestHeader(loaderConfig.requestHeader);
		if (options.resourcePath)
			loader.setResourcePath(loaderConfig.resourcePath);
		if (options.path) loader.setPath(loaderConfig.path);
		if (options.withCredentials)
			loader.setWithCredentials(loaderConfig.withCredentials);
	}

	private _applyDynamicDracoDecoderConfig(source: LoaderSource) {
		const loader = this.loaders.draco;
		const options = source.options?.draco || {};

		if (!loader || !this.loaders[source.type] || source.type !== "gltf")
			return undefined;

		const dracoDecoderConfig: DracoDecoderDynamicConfig = copyProperties(
			loader as any,
			["decoderPath", "decoderConfig", "workerLimit"]
		);

		if (options.path) loader.setDecoderPath(options.path);
		if (options.config) loader.setDecoderConfig(options.config);
		if (options.workerLimit) loader.setWorkerLimit(options.workerLimit);

		return dracoDecoderConfig;
	}

	private _resetDynamicDracoDecoderConfig(
		source: LoaderSource,
		dracoDecoderConfig?: DracoDecoderDynamicConfig
	) {
		const loader = this.loaders.draco;
		const options = source.options?.draco || {};

		if (
			!loader ||
			!dracoDecoderConfig ||
			source.type !== "gltf" ||
			!this.loaders[source.type]
		)
			return;

		if (options.path) loader.setDecoderPath(dracoDecoderConfig.decoderPath);
		if (options.config)
			loader.setDecoderConfig(dracoDecoderConfig.decoderConfig);
		if (options.workerLimit)
			loader.setWorkerLimit(dracoDecoderConfig.workerLimit);
	}

	public launchLoad(
		onLoad?: (
			source: LoaderSource,
			resource?: LoaderResource,
			error?: unknown
		) => unknown
	) {
		for (const source of this.sources) {
			if (this._requestedSourceNames.has(source.name)) continue;
			this._requestedSourceNames.add(source.name);

			const loaderConfig = this._applyDynamicConfig(source);
			const dracoDecoderConfig = this._applyDynamicDracoDecoderConfig(source);

			let settled = false;
			const handleComplete = (resource?: LoaderResource, error?: unknown) => {
				if (settled) return;
				settled = true;

				try {
					if (resource) this.loadedResources[source.name] = resource;
					if (error !== undefined) this.loadErrors[source.name] = error;

					this.loadedCount += 1;

					onLoad?.(source, resource, error);
				} finally {
					// Reset the dynamic config only once the load callback ended,
					// so concurrent sources don't pollute each other.
					this._resetDynamicConfig(source, loaderConfig);
					this._resetDynamicDracoDecoderConfig(source, dracoDecoderConfig);
				}
			};

			if (typeof source.path !== "string") {
				handleComplete(
					undefined,
					new Error(
						`Unable to load the "${source.name}" resource: the source path must be a string.`
					)
				);
				continue;
			}

			if (!this.loaders[source.type]) {
				handleComplete(
					undefined,
					new Error(
						`Unable to load the "${source.name}" resource: no loader available for the "${source.type}" type.`
					)
				);
				continue;
			}

			if (source.type === "gltf")
				this.loaders.gltf?.load(
					source.path,
					(model) => handleComplete(model),
					undefined,
					(error) => handleComplete(undefined, error)
				);

			if (source.type === "audio")
				this.loaders.audio?.load(
					source.path,
					(audioBuffer) => handleComplete(audioBuffer),
					undefined,
					(error) => handleComplete(undefined, error)
				);

			if (source.type === "image" && this.loaders.image) {
				this.loaders.image.load(
					source.path,
					async (loaderImage) => {
						try {
							let image = loaderImage;

							if (source.options?.imageBitmap) {
								const options = {
									...this.loaders.image?.options,
									...source.options?.imageBitmap
								};
								image = await createImageBitmap(image, options);
								loaderImage.close();
							}

							handleComplete(image);
						} catch (error) {
							handleComplete(undefined, error);
						}
					},
					undefined,
					(error) => handleComplete(undefined, error)
				);
			}

			if (source.type === "video")
				this.loaders.video?.load(
					source.path,
					(videoElement) => handleComplete(videoElement),
					(error) => handleComplete(undefined, error)
				);

			if (source.type === "font")
				this.loaders.font?.load(
					source.path,
					(font) => handleComplete(font),
					undefined,
					(error) => handleComplete(undefined, error)
				);
		}
	}

	public dispose() {
		this.loaders.draco?.dispose();

		this.loaders.draco = undefined;
		this.loaders.audio = undefined;
		this.loaders.font = undefined;
		this.loaders.gltf = undefined;
		this.loaders.image = undefined;
		this.loaders.video = undefined;

		this.sources = [];
		this.loadedResources = {};
		this.loadErrors = {};
		this.toLoadCount = 0;
		this.loadedCount = 0;
		this._requestedSourceNames.clear();
	}
}
