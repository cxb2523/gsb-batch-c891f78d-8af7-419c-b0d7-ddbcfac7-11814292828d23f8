// Local dev helper: run a QUnit test HTML page through puppeteer using the system
// Chrome when the puppeteer-downloaded browser is unavailable.
// Usage: node tools/run-qunit.cjs tests/tests-controller.html [timeoutMs]
const path = require('path');
const fs = require('fs');
const puppeteer = require('puppeteer');
const { runQunitPuppeteer, printOutput, printFailedTests } = require('node-qunit-puppeteer');

const target = process.argv[2];
const timeout = Number(process.argv[3] || 150000);
if (!target) {
	console.error('usage: node tools/run-qunit.cjs <tests/tests-x.html> [timeoutMs]');
	process.exit(2);
}

const targetUrl = 'file://' + path.resolve(target).split(path.sep).join('/');

const systemChrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const executablePath = fs.existsSync(systemChrome) ? systemChrome : puppeteer.executablePath();

// Chrome in this sandbox rejects ABSOLUTE --user-data-dir values ("DevTools remote
// debugging requires a non-default data directory") but accepts RELATIVE ones.
// Create the profile under tmp/ and pass a relative name with cwd=tmp.
const profileRoot = path.resolve(__dirname, '..', 'tmp');
fs.mkdirSync(profileRoot, { recursive: true });
const profileName = `qunit-profile-${process.pid}`;
const profileAbs = path.join(profileRoot, profileName);
fs.rmSync(profileAbs, { recursive: true, force: true });

(async () => {
	const originalLaunch = puppeteer.launch.bind(puppeteer);
	puppeteer.launch = (opts = {}) => originalLaunch({
		...opts,
		executablePath,
		headless: true,
		userDataDir: profileName,
		cwd: profileRoot,
		args: [
			'--allow-file-access-from-files',
			'--no-sandbox',
			'--disable-gpu',
			'--autoplay-policy=no-user-gesture-required',
			'--user-agent=puppeteer',
			...(opts.args || []),
		],
	});
	try {
		const result = await runQunitPuppeteer({ targetUrl, timeout });
		printOutput(result, console);
		printFailedTests(result, console);
		process.exit(result.stats.failed === 0 ? 0 : 1);
	} catch (err) {
		console.error('QUnit run failed:', err);
		process.exit(1);
	} finally {
		fs.rmSync(profileAbs, { recursive: true, force: true });
	}
})();
