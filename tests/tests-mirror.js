QUnit.config.autostart = false;

function check_focus() {
	document.body.style.background = document.hasFocus() ? 'white' : 'grey';
}

check_focus();
document.addEventListener('focus', check_focus);
document.addEventListener('blur', check_focus);

window.addEventListener('load', function () {
	if (navigator.userAgent === 'puppeteer') {
		document.querySelector('#get_focus').click();
	}
});

document.querySelector('#get_focus').addEventListener('click', function () {
	QUnit.config.autostart = false;
	window.location = '#';
	document.getElementById('get_focus').closest('p').remove();

	const playground = document.getElementById('playground');
	const controllerEl = document.querySelector('cpu-controller');
	const controller = controllerEl.CPU;

	/**
	 * Insert a fresh <cpu-audio> player (its own audiotag) into the playground.
	 * @param {string} id unique audio id
	 * @returns {{el: Element, cpu: Object, audio: HTMLAudioElement}}
	 */
	function makePlayer(id) {
		playground.insertAdjacentHTML('beforeend', `
			<cpu-audio id="cpu-${id}" title="player ${id}">
				<audio id="${id}" controls muted preload="auto" src="../tests-assets/blank.mp3"></audio>
			</cpu-audio>`);
		const el = document.getElementById(`cpu-${id}`);
		return { el, cpu: el.CPU, audio: document.getElementById(id) };
	}

	/** Detach every player so each test starts from a controller without an audiotag. */
	function resetPlayground() {
		playground.innerHTML = '';
	}

	/** Read the point names currently rendered in a plane panel, in DOM order. */
	function panelPointNames(planeName) {
		return Array.from(controller.planeNav(planeName).querySelectorAll('li'))
			.map((li) => controller.planeAndPointNamesFromId(li.id).pointName);
	}

	/** Read the point names currently rendered as track markers, in DOM order. */
	function trackPointNames(planeName) {
		return Array.from(controller.planeTrack(planeName).querySelectorAll('a'))
			.map((a) => controller.planeAndPointNamesFromId(a.id).pointName);
	}

	/** Resolve once the audio metadata (and thus a usable duration) is loaded. */
	function waitForMetadata(audio) {
		if (audio.readyState >= audio.HAVE_METADATA && isFinite(audio.duration) && audio.duration > 0) {
			return Promise.resolve();
		}
		return new Promise((resolve) => {
			audio.addEventListener('loadedmetadata', () => resolve(), { once: true });
		});
	}

	QUnit.testDone(resetPlayground);
	resetPlayground();
	QUnit.start();

	// ---------------------------------------------------------------------
	// Takeover : the controller must mirror the attached player's planes.
	// ---------------------------------------------------------------------
	QUnit.test('takeover mirrors planes and points from the attached player', (assert) => {
		const player = makePlayer('p1');
		player.cpu.addPlane('notes', { title: 'Notes' });
		player.cpu.addPoint('notes', 'a', { start: 30, text: 'thirty' });
		player.cpu.addPoint('notes', 'b', { start: 10, text: 'ten' });

		// controller takes the player over
		document.CPU.trigger.switchControllerTo(player.audio);
		assert.ok(controller.audiotag.isEqualNode(player.audio), 'controller audiotag is the player audiotag');
		assert.deepEqual(controller.planeNames().sort(), ['notes'], 'controller exposes the mirrored plane');
		assert.ok(controller.planeTrack('notes'), 'mirrored track exists');
		assert.ok(controller.planePanel('notes'), 'mirrored panel exists');
		assert.ok(controller.pointTrack('notes', 'a'), 'mirrored point a track marker exists');
		assert.ok(controller.pointTrack('notes', 'b'), 'mirrored point b track marker exists');
		assert.ok(controller.pointPanel('notes', 'a'), 'mirrored point a panel entry exists');
		assert.ok(controller.pointPanel('notes', 'b'), 'mirrored point b panel entry exists');

		// panel order follows ascending start, regardless of insertion order
		assert.deepEqual(panelPointNames('notes'), ['b', 'a'], 'panel entries are ordered by ascending start');
	});

	QUnit.test('controller is read-only over the player data (no write-back)', (assert) => {
		const player = makePlayer('p2');
		player.cpu.addPlane('ro');
		player.cpu.addPoint('ro', 'x', { start: 5 });
		document.CPU.trigger.switchControllerTo(player.audio);

		const before = JSON.stringify(player.audio._CPU_planes);
		// public mutators must be refused on the controller for a non-private plane
		assert.notOk(controller.addPoint('ro', 'y', { start: 6 }), 'addPoint refused on mirrored plane');
		assert.notOk(controller.bulkPoints('ro', { z: { start: 7 } }), 'bulkPoints refused on mirrored plane');
		// reading/sorting on the controller must not reorder the audiotag's own object
		controller.mirrorPanelReorder('ro');
		controller.refreshPlane('ro');
		assert.equal(JSON.stringify(player.audio._CPU_planes), before, 'audiotag._CPU_planes untouched by the controller');
		assert.notOk(controller.point('ro', 'y'), 'no point created through the controller');
	});

	// ---------------------------------------------------------------------
	// Live mutations while mirrored.
	// ---------------------------------------------------------------------
	QUnit.test('addPoint while mirrored creates one matching point, no duplicate', (assert) => {
		const player = makePlayer('p3');
		player.cpu.addPlane('live');
		document.CPU.trigger.switchControllerTo(player.audio);

		player.cpu.addPoint('live', 'first', { start: 20 });
		assert.ok(controller.pointTrack('live', 'first'), 'track marker mirrored after addPoint');
		assert.ok(controller.pointPanel('live', 'first'), 'panel entry mirrored after addPoint');

		// idempotent re-sync must not duplicate DOM nodes
		controller.redrawAllPlanes();
		assert.equal(controller.planeNav('live').querySelectorAll('li').length, 1, 'still one panel entry after redraw');
		assert.equal(controller.planeTrack('live').querySelectorAll('a').length, 1, 'still one track marker after redraw');

		player.cpu.addPoint('live', 'second', { start: 40 });
		assert.equal(controller.planeNav('live').querySelectorAll('li').length, 2, 'two panel entries after second addPoint');
		assert.equal(controller.planeTrack('live').querySelectorAll('a').length, 2, 'two track markers after second addPoint');
	});

	QUnit.test('editPoint while mirrored updates position and reorders panel', async (assert) => {
		const player = makePlayer('p4');
		await waitForMetadata(player.audio);
		player.cpu.addPlane('edit');
		player.cpu.addPoint('edit', 'p', { start: 10 });
		player.cpu.addPoint('edit', 'q', { start: 50 });
		document.CPU.trigger.switchControllerTo(player.audio);

		assert.deepEqual(panelPointNames('edit'), ['p', 'q'], 'initial ascending order');

		player.cpu.editPoint('edit', 'p', { start: 80 });
		assert.equal(controller.point('edit', 'p').start, 80, 'controller reads the edited start');
		assert.deepEqual(panelPointNames('edit'), ['q', 'p'], 'panel reordered after start change');

		const marker = controller.pointTrack('edit', 'p');
		// ratio must be recomputed against the current duration (80 / duration)
		const expected = 100 * (80 / player.audio.duration);
		assert.ok(Math.abs(parseFloat(marker.style.left) - expected) < 0.5,
			`track marker repositioned (left=${marker.style.left}, expected ~${expected.toFixed(2)}%)`);
	});

	QUnit.test('removePoint while mirrored removes only that point', (assert) => {
		const player = makePlayer('p5');
		player.cpu.addPlane('rm');
		player.cpu.addPoint('rm', 'keep', { start: 5 });
		player.cpu.addPoint('rm', 'drop', { start: 25 });
		player.cpu.addPlane('other');
		player.cpu.addPoint('other', 'alone', { start: 7 });
		document.CPU.trigger.switchControllerTo(player.audio);

		assert.ok(player.cpu.removePoint('rm', 'drop'), 'removePoint succeeds on player');
		assert.notOk(controller.pointTrack('rm', 'drop'), 'removed point track marker gone from controller');
		assert.notOk(controller.pointPanel('rm', 'drop'), 'removed point panel entry gone from controller');
		assert.ok(controller.pointTrack('rm', 'keep'), 'sibling point still present');
		assert.ok(controller.pointTrack('other', 'alone'), 'other plane untouched');
		assert.equal(controller.planeNav('rm').querySelectorAll('li').length, 1, 'only one point remains in the plane panel');
	});

	QUnit.test('clearPlane while mirrored empties the plane but keeps it', (assert) => {
		const player = makePlayer('p6');
		player.cpu.addPlane('clr');
		player.cpu.addPoint('clr', 'one', { start: 1 });
		player.cpu.addPoint('clr', 'two', { start: 2 });
		document.CPU.trigger.switchControllerTo(player.audio);

		assert.ok(player.cpu.clearPlane('clr'), 'clearPlane succeeds');
		assert.equal(controller.planeNav('clr').querySelectorAll('li').length, 0, 'all panel entries removed');
		assert.equal(controller.planeTrack('clr').querySelectorAll('a').length, 0, 'all track markers removed');
		assert.ok(controller.planeTrack('clr'), 'the plane track itself remains');
		assert.ok(controller.planePanel('clr'), 'the plane panel itself remains');
	});

	QUnit.test('bulkPoints while mirrored reconciles adds and updates without duplication', (assert) => {
		const player = makePlayer('p7');
		player.cpu.addPlane('bulk');
		player.cpu.addPoint('bulk', 'old', { start: 90 });
		document.CPU.trigger.switchControllerTo(player.audio);

		player.cpu.bulkPoints('bulk', {
			alpha: { start: 12 },
			beta: { start: 6 },
		});
		assert.ok(controller.pointPanel('bulk', 'old'), 'pre-existing point kept (bulk merges, it does not drop)');
		assert.ok(controller.pointPanel('bulk', 'alpha'), 'new bulk point alpha mirrored');
		assert.ok(controller.pointPanel('bulk', 'beta'), 'new bulk point beta mirrored');
		assert.equal(controller.planeNav('bulk').querySelectorAll('li').length, 3, 'exactly three panel entries, no duplicate');
		assert.equal(controller.planeTrack('bulk').querySelectorAll('a').length, 3, 'exactly three track markers, no duplicate');

		// updating an existing point through bulk must not create a second node
		player.cpu.bulkPoints('bulk', { alpha: { start: 99 } });
		assert.equal(controller.planeNav('bulk').querySelectorAll('li').length, 3, 'update through bulk keeps the count stable');
		assert.equal(controller.point('bulk', 'alpha').start, 99, 'bulk update is reflected in the mirrored data');
		assert.equal(controller.planeNav('bulk').querySelectorAll('li#panel_«bulk»_point_«alpha»').length, 1, 'still a single alpha node');

		assert.deepEqual(panelPointNames('bulk'), ['beta', 'old', 'alpha'], 'bulk points ordered by ascending start');

		// an actual removal is propagated too
		player.cpu.removePoint('bulk', 'old');
		assert.notOk(controller.pointPanel('bulk', 'old'), 'explicitly removed point disappears from the controller');
		assert.equal(controller.planeNav('bulk').querySelectorAll('li').length, 2, 'controller count follows the removal');
	});

	QUnit.test('removePlane while mirrored drops track and panel, other planes survive', (assert) => {
		const player = makePlayer('p8');
		player.cpu.addPlane('gone');
		player.cpu.addPoint('gone', 'g', { start: 3 });
		player.cpu.addPlane('stay');
		player.cpu.addPoint('stay', 's', { start: 4 });
		document.CPU.trigger.switchControllerTo(player.audio);

		assert.ok(player.cpu.removePlane('gone'), 'removePlane succeeds');
		assert.notOk(controller.planeTrack('gone'), 'removed plane track gone');
		assert.notOk(controller.planePanel('gone'), 'removed plane panel gone');
		assert.notOk(controller.plane('gone'), 'plane no longer readable on controller');
		assert.ok(controller.planeTrack('stay'), 'other plane track survives');
		assert.ok(controller.planePanel('stay'), 'other plane panel survives');
	});

	// ---------------------------------------------------------------------
	// Switching players : no leakage between players' private data.
	// ---------------------------------------------------------------------
	QUnit.test('switching players does not carry previous planes or points', (assert) => {
		const a = makePlayer('a1');
		a.cpu.addPlane('alpha-plane');
		a.cpu.addPoint('alpha-plane', 'ap', { start: 11 });
		document.CPU.trigger.switchControllerTo(a.audio);
		assert.ok(controller.planeTrack('alpha-plane'), 'first player plane mirrored');

		const b = makePlayer('b1');
		b.cpu.addPlane('beta-plane');
		b.cpu.addPoint('beta-plane', 'bp', { start: 22 });
		document.CPU.trigger.switchControllerTo(b.audio);

		assert.ok(controller.audiotag.isEqualNode(b.audio), 'controller now targets the second player');
		assert.notOk(controller.planeTrack('alpha-plane'), 'previous player plane removed from controller');
		assert.notOk(controller.planePanel('alpha-plane'), 'previous player panel removed from controller');
		assert.notOk(controller.plane('alpha-plane'), 'previous plane data not readable anymore');
		assert.ok(controller.planeTrack('beta-plane'), 'new player plane mirrored');
		assert.ok(controller.pointTrack('beta-plane', 'bp'), 'new player point mirrored');
		assert.deepEqual(controller.planeNames(), ['beta-plane'], 'only the new player plane names remain');
	});

	QUnit.test('controller-private planes are rebuilt and do not leak into players', (assert) => {
		const a = makePlayer('a2');
		a.cpu.addPlane('shared');
		document.CPU.trigger.switchControllerTo(a.audio);
		// simulate a controller-private (system) plane, e.g. the playlist kind
		assert.ok(controller.addPlane('_private', { _comp: true, track: false }), 'private plane accepted on controller');
		controller.addPoint('_private', 'pp', { start: 1 });
		assert.ok(controller.plane('_private'), 'private plane exists on controller');
		assert.notOk(a.audio._CPU_planes._private, 'private plane never written back to the audiotag');

		const b = makePlayer('b2');
		b.cpu.addPlane('other-shared');
		document.CPU.trigger.switchControllerTo(b.audio);
		assert.notOk(controller.plane('_private'), 'previous controller-private plane cleared on switch');
		assert.notOk(b.audio._CPU_planes._private, 'private plane never leaks to the new audiotag');
	});

	// ---------------------------------------------------------------------
	// Duration unknown / changing.
	// ---------------------------------------------------------------------
	QUnit.test('unknown duration (Infinity) paints no ratio, then durationchange repositions', (assert) => {
		const player = makePlayer('d1');
		player.cpu.addPlane('timing');
		// force an unknown streamed-like duration before metadata is usable
		Object.defineProperty(player.audio, 'duration', { configurable: true, value: Infinity });
		player.cpu.addPoint('timing', 'late', { start: 30, end: 40 });
		document.CPU.trigger.switchControllerTo(player.audio);

		const marker = controller.pointTrack('timing', 'late');
		assert.ok(marker, 'marker exists even with unknown duration');
		assert.equal(marker.style.left, '', 'no left ratio painted while duration is Infinity');
		assert.equal(marker.style.right, '', 'no right ratio painted while duration is Infinity');

		// metadata arrives : a real duration and a durationchange event
		const realDuration = 100;
		Object.defineProperty(player.audio, 'duration', { configurable: true, value: realDuration });
		player.audio.dispatchEvent(new Event('durationchange'));

		assert.ok(Math.abs(parseFloat(marker.style.left) - 30) < 0.5,
			`left positioned after durationchange (${marker.style.left})`);
		assert.ok(Math.abs(parseFloat(marker.style.right) - 60) < 0.5,
			`right positioned after durationchange (${marker.style.right})`);
	});

	QUnit.test('loadedmetadata repositions mirrored points', (assert) => {
		const player = makePlayer('d2');
		player.cpu.addPlane('meta');
		Object.defineProperty(player.audio, 'duration', { configurable: true, value: NaN });
		player.cpu.addPoint('meta', 'm', { start: 25 });
		document.CPU.trigger.switchControllerTo(player.audio);

		const marker = controller.pointTrack('meta', 'm');
		assert.equal(marker.style.left, '', 'no ratio while duration is NaN');

		Object.defineProperty(player.audio, 'duration', { configurable: true, value: 200 });
		player.audio.dispatchEvent(new Event('loadedmetadata'));
		assert.ok(Math.abs(parseFloat(marker.style.left) - 12.5) < 0.5,
			`positioned after loadedmetadata (${marker.style.left})`);
	});

	QUnit.test('zero duration does not paint, later change does', (assert) => {
		const player = makePlayer('d3');
		player.cpu.addPlane('zero');
		Object.defineProperty(player.audio, 'duration', { configurable: true, value: 0 });
		player.cpu.addPoint('zero', 'z', { start: 10 });
		document.CPU.trigger.switchControllerTo(player.audio);

		const marker = controller.pointTrack('zero', 'z');
		assert.equal(marker.style.left, '', 'no ratio while duration is 0');

		Object.defineProperty(player.audio, 'duration', { configurable: true, value: 50 });
		player.audio.dispatchEvent(new Event('durationchange'));
		assert.ok(Math.abs(parseFloat(marker.style.left) - 20) < 0.5,
			`positioned once duration becomes valid (${marker.style.left})`);
	});

	QUnit.test('declared data-duration is used while the media duration is unknown', (assert) => {
		const player = makePlayer('d5');
		// media duration unusable (streamed / not loaded), but the integrator
		// declares a real duration on the <cpu-audio> element (copied to
		// audiotag.dataset.duration at build time)
		Object.defineProperty(player.audio, 'duration', { configurable: true, value: Infinity });
		player.el.setAttribute('duration', '40');
		player.el.copyAttributesToMediaDataset();

		player.cpu.addPlane('forced');
		player.cpu.addPoint('forced', 'fp', { start: 10 });
		document.CPU.trigger.switchControllerTo(player.audio);

		const marker = controller.pointTrack('forced', 'fp');
		assert.equal(player.audio.dataset.duration, 40, 'declared duration copied onto the audiotag dataset');
		assert.ok(Math.abs(parseFloat(marker.style.left) - 25) < 0.5,
			`ratio computed from the declared data-duration (${marker.style.left})`);

		// once the real media duration arrives, it takes precedence over the hint
		Object.defineProperty(player.audio, 'duration', { configurable: true, value: 20 });
		player.audio.dispatchEvent(new Event('durationchange'));
		assert.ok(Math.abs(parseFloat(marker.style.left) - 50) < 0.5,
			`ratio recomputed from the real duration after durationchange (${marker.style.left})`);
	});

	QUnit.test('a detached player duration events do not repaint the controller', (assert) => {
		const a = makePlayer('e1');
		a.cpu.addPlane('first');
		a.cpu.addPoint('first', 'f', { start: 10 });
		document.CPU.trigger.switchControllerTo(a.audio);

		const b = makePlayer('e2');
		b.cpu.addPlane('second');
		b.cpu.addPoint('second', 's', { start: 10 });
		document.CPU.trigger.switchControllerTo(b.audio);

		// an event on the no-longer-attached audiotag must not throw nor repaint
		const currentMarker = controller.pointTrack('second', 's');
		const before = currentMarker.style.left;
		assert.ok(a.audio.dispatchEvent(new Event('durationchange')), 'old audiotag still dispatches');
		assert.equal(controller.pointTrack('first', 'f'), null, 'old plane still absent after stray event');
		assert.equal(currentMarker.style.left, before, 'current marker untouched by the stray old event');
	});

	QUnit.test('track positions are recomputed against the current audio total duration', async (assert) => {
		const player = makePlayer('d4');
		await waitForMetadata(player.audio);
		player.cpu.addPlane('ratio');
		document.CPU.trigger.switchControllerTo(player.audio);
		const duration = player.audio.duration;
		assert.ok(duration && isFinite(duration) && duration > 0, 'fixture audio has a usable duration');

		player.cpu.addPoint('ratio', 'quarter', { start: duration / 4 });
		const marker = controller.pointTrack('ratio', 'quarter');
		assert.ok(Math.abs(parseFloat(marker.style.left) - 25) < 0.5,
			`point at duration/4 sits at 25% (${marker.style.left})`);
	});
});
