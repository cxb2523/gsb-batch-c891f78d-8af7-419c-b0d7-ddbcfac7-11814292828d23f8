import "reflect-metadata";

import { Loader } from "three";
import { firstValueFrom } from "rxjs";

import type { LoaderSource } from "../src/common";

// `three@0.187` ships a deprecated CJS wrapper that `require()`s its ESM build,
// which Jest can't execute — so the runtime surface used by the loader is mocked.
jest.mock("three", () => {
	class LoadingManager {
		onLoad?: () => void;
		onProgress?: () => void;
		onError?: () => void;
	}

	class Loader {
		crossOrigin = "anonymous";
		path = "";
		resourcePath = "";
		requestHeader: Record<string, unknown> = {};
		withCredentials = false;

		constructor(public manager?: LoadingManager) {}

		setCrossOrigin(value: string) {
			this.crossOrigin = value;
			return this;
		}
		setPath(value: string) {
			this.path = value;
			return this;
		}
		setResourcePath(value: string) {
			this.resourcePath = value;
			return this;
		}
		setRequestHeader(value: Record<string, unknown>) {
			this.requestHeader = value;
			return this;
		}
		setWithCredentials(value: boolean) {
			this.withCredentials = value;
			return this;
		}
		load() {}
		loadAsync() {}
		parse() {}
	}

	class AudioLoader extends Loader {}
	class ImageBitmapLoader extends Loader {
		options: unknown;
		setOptions(options: unknown) {
			this.options = options;
			return this;
		}
	}

	class BaseEvent {}
	class EventDispatcher {
		addEventListener() {}
		removeEventListener() {}
		dispatchEvent() {}
	}
	class Object3D {}
	class ObjectLoader extends Loader {}
	class Material {}
	class Texture {}

	return {
		LoadingManager,
		Loader,
		AudioLoader,
		ImageBitmapLoader,
		BaseEvent,
		EventDispatcher,
		Object3D,
		ObjectLoader,
		Material,
		Texture
	};
});

jest.mock("three/examples/jsm/Addons", () => ({
	FontLoader: class FontLoader {
		constructor(public manager?: unknown) {}
	}
}));

jest.mock("three/examples/jsm/loaders/GLTFLoader.js", () => ({
	GLTFLoader: class GLTFLoader {
		dracoLoader: unknown;
		constructor(public manager?: unknown) {}
		setDRACOLoader(loader: unknown) {
			this.dracoLoader = loader;
		}
	}
}));

jest.mock("three/examples/jsm/loaders/DRACOLoader.js", () => ({
	DRACOLoader: class DRACOLoader {
		decoderPath = "";
		decoderConfig: unknown = {};
		workerLimit = 4;
		disposed = false;
		constructor(public manager?: unknown) {}
		setDecoderPath(path: string) {
			this.decoderPath = path;
		}
		setDecoderConfig(config: unknown) {
			this.decoderConfig = config;
		}
		setWorkerLimit(limit: number) {
			this.workerLimit = limit;
		}
		dispose() {
			this.disposed = true;
		}
	}
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { LoaderService } = require("../src/core/register/loader/loader.service") as typeof import("../src/core/register/loader/loader.service");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { LoaderController } = require("../src/core/register/loader/loader.controller") as typeof import("../src/core/register/loader/loader.controller");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { LoaderModule } = require("../src/core/register/loader/loader.module") as typeof import("../src/core/register/loader/loader.module");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { RegisterPropsBlueprint } = require("../src/common") as typeof import("../src/common");

type FakeOutcome = { resource?: unknown; error?: unknown; delay?: number };

/** A controllable loader (real `Loader` instance so dynamic config applies). */
class FakeLoader extends Loader {
	public static instances: FakeLoader[] = [];

	public outcomes = new Map<string, FakeOutcome>();
	public loadCalls: string[] = [];

	constructor() {
		super();
		FakeLoader.instances.push(this);
	}

	load(
		url: string,
		onLoad?: (data: any) => void,
		_onProgress?: (event: ProgressEvent) => void,
		onError?: (event: unknown) => void
	): void {
		this.loadCalls.push(url);
		const outcome = this.outcomes.get(url) ?? { resource: { url } };

		setTimeout(() => {
			if (outcome.error !== undefined) onError?.(outcome.error);
			else onLoad?.(outcome.resource);
		}, outcome.delay ?? 0);
	}
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

interface Harness {
	service: InstanceType<typeof LoaderService>;
	controller: InstanceType<typeof LoaderController>;
	module: InstanceType<typeof LoaderModule>;
	fakes: Record<string, FakeLoader>;
}

const setup = (sources: LoaderSource[]): Harness => {
	const service = new LoaderService();
	const controller = new LoaderController(service);
	const props = new RegisterPropsBlueprint();
	props.loadResourcesOnInit = false;
	const module = new LoaderModule(controller, service, props);

	service.init(sources);

	const fakes: Record<string, FakeLoader> = {
		gltf: new FakeLoader(),
		audio: new FakeLoader(),
		image: new FakeLoader(),
		font: new FakeLoader(),
		video: new FakeLoader()
	};

	service.loaders.gltf = fakes.gltf as any;
	service.loaders.audio = fakes.audio as any;
	service.loaders.image = fakes.image as any;
	service.loaders.font = fakes.font as any;
	service.loaders.video = fakes.video as any;

	return { service, controller, module, fakes };
};

const SOURCES: LoaderSource[] = [
	{ name: "model", type: "gltf", path: "/model.glb" },
	{ name: "sound", type: "audio", path: "/sound.mp3" },
	{ name: "picture", type: "image", path: "/picture.png" },
	{ name: "typeface", type: "font", path: "/typeface.json" },
	{ name: "clip", type: "video", path: "/clip.mp4" }
];

describe("LoaderService progress tracking", () => {
	test("all resources complete: counts are monotonic and loadCompleted$ emits exactly once with every resource", async () => {
		const { service, controller, module } = setup(SOURCES);

		const progress: Array<{ loadedCount: number; toLoadCount: number }> = [];
		const completed: Array<{
			loadedCount: number;
			toLoadCount: number;
			loadedResources: Record<string, unknown>;
		}> = [];

		const sub = controller.load$.subscribe((payload) => {
			progress.push({
				loadedCount: payload.loadedCount,
				toLoadCount: payload.toLoadCount
			});
		});
		const completedSub = controller.loadCompleted$.subscribe((payload) => {
			completed.push(payload);
		});

		module.load();
		await flush();

		expect(progress).toHaveLength(SOURCES.length);
		expect(progress.map((p) => p.loadedCount)).toEqual([1, 2, 3, 4, 5]);
		progress.forEach((p) => expect(p.toLoadCount).toBe(SOURCES.length));

		expect(service.loadedCount).toBe(SOURCES.length);
		expect(service.toLoadCount).toBe(SOURCES.length);
		expect(Object.keys(service.loadedResources).sort()).toEqual(
			SOURCES.map((s) => s.name).sort()
		);
		expect(service.loadErrors).toEqual({});

		expect(completed).toHaveLength(1);
		expect(completed[0]?.loadedCount).toBe(SOURCES.length);
		expect(completed[0]?.toLoadCount).toBe(SOURCES.length);
		expect(Object.keys(completed[0]?.loadedResources ?? {}).sort()).toEqual(
			SOURCES.map((s) => s.name).sort()
		);

		sub.unsubscribe();
		completedSub.unsubscribe();
	});

	test("a failing resource still advances the count, keeps diagnosable info and doesn't block completion", async () => {
		const { service, controller, module, fakes } = setup(SOURCES);

		const failure = new Error("boom: unable to fetch /sound.mp3");
		fakes.audio.outcomes.set("/sound.mp3", { error: failure });

		const errorPayloads: Array<{
			name: string;
			error?: unknown;
			resource?: unknown;
		}> = [];
		const completed: Array<unknown> = [];

		const sub = controller.load$.subscribe((payload) => {
			if (payload.error !== undefined)
				errorPayloads.push({
					name: payload.source.name,
					error: payload.error,
					resource: payload.resource
				});
		});
		const completedSub = controller.loadCompleted$.subscribe((payload) => {
			completed.push(payload);
		});

		module.load();
		await flush();

		// Every source settled exactly once, including the failed one.
		expect(service.loadedCount).toBe(SOURCES.length);
		expect(completed).toHaveLength(1);

		// The failed resource is not in the loaded resources...
		expect(Object.keys(service.loadedResources).sort()).toEqual(
			SOURCES.filter((s) => s.name !== "sound")
				.map((s) => s.name)
				.sort()
		);

		// ...but the error is kept for diagnosis, both on the service and the stream.
		expect(service.loadErrors["sound"]).toBe(failure);
		expect(errorPayloads).toHaveLength(1);
		expect(errorPayloads[0]?.name).toBe("sound");
		expect(errorPayloads[0]?.error).toBe(failure);
		expect(errorPayloads[0]?.resource).toBeUndefined();

		sub.unsubscribe();
		completedSub.unsubscribe();
	});

	test("re-launching skips settled sources and doesn't count them twice", async () => {
		const { service, controller, module } = setup(SOURCES);

		const completed: Array<unknown> = [];
		const completedSub = controller.loadCompleted$.subscribe((payload) => {
			completed.push(payload);
		});

		// Launch twice in a row: in-flight sources must not be requested twice.
		module.load();
		module.load();
		await flush();

		expect(service.loadedCount).toBe(SOURCES.length);
		expect(completed).toHaveLength(1);

		// Launch again once everything settled: nothing left to do.
		module.load();
		await flush();

		expect(service.loadedCount).toBe(SOURCES.length);
		expect(service.toLoadCount).toBe(SOURCES.length);
		expect(completed).toHaveLength(1);
		expect(Object.keys(service.loadedResources)).toHaveLength(SOURCES.length);

		completedSub.unsubscribe();
	});

	test("dispose releases loaders & resources, and re-init restarts with a clean count", async () => {
		const { service, controller, module } = setup(SOURCES);

		const completed: Array<{ loadedCount: number; toLoadCount: number }> = [];
		const completedSub = controller.loadCompleted$.subscribe((payload) => {
			completed.push(payload);
		});

		module.load();
		await flush();
		expect(service.loadedCount).toBe(SOURCES.length);

		const draco = service.loaders.draco as unknown as { disposed: boolean };

		service.dispose();

		expect(draco.disposed).toBe(true);
		expect(service.loaders).toEqual({});
		expect(service.sources).toEqual([]);
		expect(service.loadedResources).toEqual({});
		expect(service.loadErrors).toEqual({});
		expect(service.loadedCount).toBe(0);
		expect(service.toLoadCount).toBe(0);

		// Re-init: counting restarts from zero and loading works again.
		const newSources: LoaderSource[] = [
			{ name: "model-2", type: "gltf", path: "/model-2.glb" },
			{ name: "sound-2", type: "audio", path: "/sound-2.mp3" }
		];
		service.init(newSources);

		expect(service.loadedCount).toBe(0);
		expect(service.toLoadCount).toBe(newSources.length);
		expect(service.loaders.gltf).toBeDefined();
		expect(service.loaders.draco).toBeDefined();

		service.loaders.gltf = new FakeLoader() as any;
		service.loaders.audio = new FakeLoader() as any;

		module.load();
		await flush();

		expect(service.loadedCount).toBe(newSources.length);
		expect(Object.keys(service.loadedResources).sort()).toEqual([
			"model-2",
			"sound-2"
		]);
		expect(completed).toHaveLength(2);
		expect(completed[1]?.loadedCount).toBe(newSources.length);
		expect(completed[1]?.toLoadCount).toBe(newSources.length);

		completedSub.unsubscribe();
	});

	test("dynamic loader config stays applied until the load callback ends, then resets", async () => {
		const sources: LoaderSource[] = [
			{
				name: "model",
				type: "gltf",
				path: "/model.glb",
				options: {
					crossOrigin: "use-credentials",
					path: "/models/",
					draco: { path: "/custom-decoder/" }
				}
			}
		];
		const { service, module, fakes } = setup(sources);

		const gltf = fakes.gltf;
		gltf.setPath("/default-path/");
		gltf.setCrossOrigin("anonymous");

		const draco = service.loaders.draco as unknown as {
			decoderPath: string;
		};
		draco.decoderPath = "/default-decoder/";

		const observed: Array<{ path: string; decoderPath: string }> = [];
		service.launchLoad(() => {
			// Inside the load callback: the dynamic config must still be applied.
			observed.push({
				path: gltf.path,
				decoderPath: draco.decoderPath
			});
		});

		// The dynamic config is applied synchronously when the load starts...
		expect(gltf.path).toBe("/models/");
		expect(gltf.crossOrigin).toBe("use-credentials");
		expect(draco.decoderPath).toBe("/custom-decoder/");

		await flush();

		// ...it was still applied while the callback ran...
		expect(observed).toEqual([
			{ path: "/models/", decoderPath: "/custom-decoder/" }
		]);

		// ...and it is reset only after the callback ended.
		expect(gltf.path).toBe("/default-path/");
		expect(gltf.crossOrigin).toBe("anonymous");
		expect(draco.decoderPath).toBe("/default-decoder/");

		expect(service.loadedCount).toBe(1);
	});

	test("module exposes the loading observables and state getters", async () => {
		const { module } = setup(SOURCES);

		const completedPromise = firstValueFrom(module.getLoadCompleted$());

		module.load();
		const payload = await completedPromise;

		expect(module.getLoadedCount()).toBe(SOURCES.length);
		expect(module.getToLoadCount()).toBe(SOURCES.length);
		expect(Object.keys(module.getLoadedResources())).toHaveLength(
			SOURCES.length
		);
		expect(module.getLoadErrors()).toEqual({});
		expect(payload.loadedCount).toBe(SOURCES.length);
	});
});
