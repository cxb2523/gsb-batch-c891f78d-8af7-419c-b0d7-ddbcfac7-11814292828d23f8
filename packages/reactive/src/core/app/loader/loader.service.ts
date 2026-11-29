import { Lifecycle, scoped } from "tsyringe";

import type { LoadedResourcePayload, LoaderResource } from "@/common";
import { LoaderService as RegisterLoaderService } from "../../register/loader/loader.service";

@scoped(Lifecycle.ContainerScoped)
export class LoaderService
	implements
		Pick<
			RegisterLoaderService,
			"toLoadCount" | "loadedCount" | "loadedResources" | "loadErrors"
		>
{
	public loadedResources: Record<string, LoaderResource> = {};
	public loadErrors: Record<string, unknown> = {};
	public toLoadCount = 0;
	public loadedCount = 0;

	public handleLoad(payload: LoadedResourcePayload) {
		const { source, resource, error, loadedCount, toLoadCount } = payload;

		if (resource) this.loadedResources[source.name] = resource;
		if (error !== undefined) this.loadErrors[source.name] = error;

		this.loadedCount = loadedCount;
		this.toLoadCount = toLoadCount;
	}
}
