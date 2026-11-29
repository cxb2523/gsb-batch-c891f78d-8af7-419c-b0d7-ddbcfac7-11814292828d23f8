import { Subscription } from "rxjs";
import { inject, Lifecycle, scoped } from "tsyringe";

import type { Module } from "@/common";
import { LoaderController } from "./loader.controller";
import { LoaderService } from "./loader.service";

@scoped(Lifecycle.ContainerScoped)
export class LoaderModule implements Module {
	private _subscriptions: Subscription[] = [];

	constructor(
		@inject(LoaderController) private readonly _controller: LoaderController,
		@inject(LoaderService) private readonly _service: LoaderService
	) {}

	public init() {
		this._subscriptions.push();
	}

	public getLoadedResources() {
		return this._service.loadedResources;
	}

	public getLoadErrors() {
		return this._service.loadErrors;
	}

	public getLoadedCount() {
		return this._service.loadedCount;
	}

	public getToLoadCount() {
		return this._service.toLoadCount;
	}

	public getLoad$() {
		return this._controller.load$;
	}

	public getLoadCompleted$() {
		return this._controller.loadCompleted$;
	}

	public dispose() {
		this._subscriptions.forEach((sub) => sub.unsubscribe());
		this._subscriptions = [];
	}
}
