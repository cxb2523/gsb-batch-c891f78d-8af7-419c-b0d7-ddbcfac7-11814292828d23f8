import { deserializeObject3D } from "@quick-threejs/utils";
import { filter, fromEvent, map, share, shareReplay, tap } from "rxjs";
import { type GLTF, type GLTFParser, Font } from "three/examples/jsm/Addons";
import { inject, Lifecycle, scoped } from "tsyringe";

import {
	type SerializedLoadedResourcePayload,
	type LoadedResourcePayload,
	LOADER_SERIALIZED_LOAD_TOKEN
} from "@/common";
import { AnimationClip, AnimationClipJSON, Camera, Group } from "three";
import { LoaderService } from "./loader.service";

@scoped(Lifecycle.ContainerScoped)
export class LoaderController {
	public readonly load$ = fromEvent<
		MessageEvent<
			| {
					token: string;
					payload: SerializedLoadedResourcePayload;
			  }
			| undefined
		>
	>(self, "message").pipe(
		filter(
			(event) =>
				event.data?.token === LOADER_SERIALIZED_LOAD_TOKEN &&
				(!!event.data?.payload?.resource || !!event.data?.payload?.error)
		),
		map((event) => {
			const { payload } = event.data || {};

			if (payload?.source?.type === "gltf") {
				const resource = payload.resource as unknown as {
					animations?: AnimationClipJSON[];
					cameras?: string[];
					parser?: Partial<GLTFParser> & { json: GLTFParser["json"] };
					scene?: string;
					scenes?: string[];
					userData?: GLTF["userData"];
				};
				const animations = resource.animations?.map((animation) =>
					AnimationClip.parse(animation)
				);
				const cameras = resource.cameras?.map(
					(camera) => deserializeObject3D(camera) as Camera
				);
				const scenes = resource.scenes?.map(
					(scene) => deserializeObject3D(scene) as Group
				);
				const scene = scenes?.[0];

				return {
					...payload,
					resource: { ...resource, animations, cameras, scene, scenes }
				} as LoadedResourcePayload;
			}

			if (payload?.source?.type === "font")
				return {
					...payload,
					resource: new Font((payload.resource as unknown as Font).data)
				} as LoadedResourcePayload;

			return payload as LoadedResourcePayload;
		}),
		tap((payload) => this._service.handleLoad(payload)),
		share()
	);

	public readonly loadCompleted$ = this.load$.pipe(
		filter(
			(payload) => !!payload && payload.toLoadCount === payload.loadedCount
		),
		map((payload) => ({
			loadedCount: payload.loadedCount,
			toLoadCount: payload.toLoadCount,
			loadedResources: this._service.loadedResources,
			loadErrors: this._service.loadErrors
		})),
		shareReplay({ bufferSize: 1, refCount: true })
	);

	constructor(
		@inject(LoaderService) private readonly _service: LoaderService
	) {}
}
