import { uncertainDuration, audiotagDuration } from '../mediatag/time.js';

/**
 * @summary Mirroring layer for the global <cpu-controller>.
 *
 * The controller NEVER owns annotation data. The single source of truth for a
 * plane/point is the currently attached audiotag's `_CPU_planes` object
 * (plus the controller's own private `_planes`, used only by system features as
 * the playlist). Every method below only reads player data and rebuilds or moves
 * DOM elements inside the controller shadow tree : it never writes back to the
 * audiotag, so a player can never be corrupted by its own mirror.
 */
export const mirror = {

	/**
	 * @summary Point names of a plane, ordered by ascending `start`, without
	 *          mutating the underlying data (the controller must not reorder
	 *          the audiotag's own points object).
	 * @private
	 *
	 * @param      {string}  planeName  The plane name
	 * @return     {Array<string>}      Ordered point names
	 */
	mirroredPointNamesSorted: function(planeName) {
		const points = this.planePoints(planeName);
		if (!points) {
			return [];
		}
		return Object.entries(points)
			.sort(([, point_a], [, point_b]) => point_a.start - point_b.start)
			.map(([pointName]) => pointName);
	},

	/**
	 * @summary Rebuild the panel of a mirrored plane in start-ascending order,
	 *          using the audiotag data as the only source.
	 * @private
	 *
	 * @param      {string}  planeName  The plane name
	 */
	mirrorPanelReorder: function(planeName) {
		const panel = this.planePanel(planeName);
		if (!panel) {
			return;
		}
		let previous_element;
		for (const pointName of this.mirroredPointNamesSorted(planeName)) {
			const element = this.pointPanel(planeName, pointName);
			if (element) {
				previous_element?.insertAdjacentElement('afterend', element);
				previous_element = element;
			}
		}
	},

	/**
	 * @summary Draw (or rebuild) one mirrored plane and all of its points from
	 *          the audiotag's `_CPU_planes`. Idempotent : calling it twice does
	 *          not duplicate tracks, panels or points.
	 * @private
	 *
	 * @param      {string}  planeName  The plane name
	 */
	mirrorPlane: function(planeName) {
		const planeData = this.audiotag?._CPU_planes?.[planeName];
		if (!planeData) {
			// source plane is gone : drop any lingering DOM, do not keep orphans
			this.planeTrack(planeName)?.remove();
			this.planePanel(planeName)?.remove();
			return;
		}
		// drawPlane() removes an existing track/panel before rebuilding, so no
		// duplication can survive a re-sync
		this.drawPlane(planeName);
		this.mirrorPlanePoints(planeName);
	},

	/**
	 * @summary Rebuild every point (track marker + panel entry) of a mirrored
	 *          plane, positions recomputed against the current audiotag duration
	 *          and panels sorted by ascending start.
	 * @private
	 *
	 * @param      {string}  planeName  The plane name
	 */
	mirrorPlanePoints: function(planeName) {
		for (const pointName of this.mirroredPointNamesSorted(planeName)) {
			this.drawPoint(planeName, pointName);
		}
		this.mirrorPanelReorder(planeName);
	},

	/**
	 * @summary Mirror a single point add/edit. Creates or refreshes its track
	 *          marker and panel entry, then keeps the panel sorted.
	 * @private
	 *
	 * @param      {string}  planeName  The plane name
	 * @param      {string}  pointName  The point name
	 */
	mirrorPoint: function(planeName, pointName) {
		if (!this.audiotag?._CPU_planes?.[planeName]?.points?.[pointName]) {
			// point disappeared at the source : remove only its own DOM nodes
			this.pointTrack(planeName, pointName)?.remove();
			this.pointPanel(planeName, pointName)?.remove();
			return;
		}
		this.drawPoint(planeName, pointName);
		this.mirrorPanelReorder(planeName);
	},

	/**
	 * @summary Mirror a point removal. Only the matching DOM nodes are removed,
	 *          every other plane/point stays untouched.
	 * @private
	 *
	 * @param      {string}  planeName  The plane name
	 * @param      {string}  pointName  The point name
	 */
	mirrorRemovePoint: function(planeName, pointName) {
		this.pointTrack(planeName, pointName)?.remove();
		this.pointPanel(planeName, pointName)?.remove();
		this.mirrorPanelReorder(planeName);
	},

	/**
	 * @summary Mirror a plane removal : its track and panel are dropped without
	 *          touching any other plane.
	 * @private
	 *
	 * @param      {string}  planeName  The plane name
	 */
	mirrorRemovePlane: function(planeName) {
		this.planeTrack(planeName)?.remove();
		this.planePanel(planeName)?.remove();
	},

	/**
	 * @summary Full re-sync of the controller against the attached audiotag.
	 *          Used when the controller takes over a player : it wipes every
	 *          annotation DOM (the previous player's private planes/points cannot
	 *          leak through), then rebuilds only what the new audiotag owns,
	 *          keeping the controller's own private planes (_playlist, …).
	 * @private
	 */
	syncMirroredPlanes: function() {
		const planesContainer = this.container;
		// remove only annotation DOM, keep the rest of the interface (#line,
		// main controls, injected styles, …)
		planesContainer.querySelectorAll('aside, details.panel').forEach((element) => element.remove());

		// controller-private planes first (playlist, borders, …), then the
		// audiotag's public planes. No key is duplicated thanks to the merge.
		const planeNames = Object.keys({
			...this._planes,
			...(this.audiotag?._CPU_planes ?? {}),
		});
		for (const planeName of planeNames) {
			this.drawPlane(planeName);
			this.mirrorPlanePoints(planeName);
		}
	},

	/**
	 * @summary Recompute every mirrored point's track position against the
	 *          current audiotag duration. Called on `durationchange` /
	 *          `loadedmetadata`, and after a re-sync. Does nothing while the
	 *          duration is still unknown (Infinity/NaN/0) so no bogus ratio is
	 *          ever painted.
	 * @private
	 */
	repositionMirroredTracks: function() {
		const audiotag = this.audiotag;
		if (!audiotag) {
			return;
		}
		// honor a manually declared data-duration while the media duration is
		// still unknown, but never compute a ratio from an unusable duration
		const duration = audiotagDuration(audiotag);
		if (uncertainDuration(duration)) {
			// duration still unknown : wait for the next durationchange/loadedmetadata
			return;
		}

		const repositionPlane = (planeName, points) => {
			if (this.plane(planeName)?.track) {
				for (const pointName of Object.keys(points ?? {})) {
					const pointTrack = this.pointTrack(planeName, pointName);
					if (pointTrack) {
						const { start, end } = points[pointName];
						this.positionTimeElement(pointTrack, start, end);
					}
				}
			}
		};

		// audiotag-owned planes
		for (const [planeName, planeData] of Object.entries(audiotag._CPU_planes ?? {})) {
			repositionPlane(planeName, planeData.points);
		}
		// controller-private planes (playlist has no track, borders does)
		for (const [planeName, planeData] of Object.entries(this._planes)) {
			repositionPlane(planeName, planeData.points);
		}
	},
};

export default mirror;
