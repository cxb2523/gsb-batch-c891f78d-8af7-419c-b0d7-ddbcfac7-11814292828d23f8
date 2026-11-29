/**
 * Neovid switch-source acceptance test (self-contained).
 *
 * Serves the app statically with HTTP Range support, records small WebM clips
 * through Chromium into the OS temp dir (nothing binary is committed), then
 * drives the real UI and asserts the switch-source contract:
 *
 *  1. Switching URL videos writes back the old video's watched percentage.
 *  2. The new video resumes at its own saved progress, not the old one's.
 *  3. Entries are keyed by video address, so same-title/different-URL entries
 *     stay separate and never overwrite each other.
 *  4. Rapid consecutive switches: only the last request restores its time;
 *     stale metadata callbacks cannot move the playhead.
 *  5. Local file switches revoke the old blob: URLs for both video and subtitle.
 *  6. Local recent entries still prompt to reselect; URL entries keep working.
 *  7. Export/import format and the 30-entry cap are unchanged.
 *  8. Watch Later releases the local blob: URLs it only created for storage.
 *
 * Run: node tests/acceptance.js   (requires the `playwright` package)
 */
const { chromium } = require("playwright");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const TMP = path.join(os.tmpdir(), "neovid-acceptance-media");
const MEDIA = path.join(TMP, "media");
const MEDIA_ALT = path.join(TMP, "media-alt");
const PORT = Number(process.env.NEOVID_TEST_PORT || 5123);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webm": "video/webm",
  ".vtt": "text/vtt",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".xml": "application/xml",
};

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname);
      if (urlPath === "/") urlPath = "/index.html";
      let base = ROOT;
      if (urlPath.startsWith("/media/")) {
        base = MEDIA;
        urlPath = urlPath.slice("/media".length);
      } else if (urlPath.startsWith("/media-alt/")) {
        base = MEDIA_ALT;
        urlPath = urlPath.slice("/media-alt".length);
      }
      const file = path.join(base, urlPath);
      if (!file.startsWith(base) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        res.end("not found");
        return;
      }
      const stat = fs.statSync(file);
      const type = MIME[path.extname(file)] || "application/octet-stream";
      const range = req.headers.range;
      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range);
        const start = m && m[1] ? parseInt(m[1], 10) : 0;
        let end = m && m[2] ? parseInt(m[2], 10) : stat.size - 1;
        if (start > end || start >= stat.size) {
          res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
          res.end();
          return;
        }
        end = Math.min(end, stat.size - 1);
        res.writeHead(206, {
          "Content-Type": type,
          "Content-Length": end - start + 1,
          "Content-Range": `bytes ${start}-${end}/${stat.size}`,
          "Accept-Ranges": "bytes",
          "Cache-Control": "no-store",
        });
        fs.createReadStream(file, { start, end }).pipe(res);
        return;
      }
      res.writeHead(200, {
        "Content-Type": type,
        "Content-Length": stat.size,
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
      });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(PORT, "127.0.0.1", () => resolve(server));
  });
}

/** Record a clip through Chromium so it is a playable WebM (VP8). */
async function recordClip(browser, name, seconds, color) {
  const dir = path.join(TMP, "rec", name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const context = await browser.newContext({
    recordVideo: { dir, size: { width: 320, height: 180 } },
    viewport: { width: 320, height: 180 },
  });
  const page = await context.newPage();
  await page.setContent(`<!doctype html><html><body style="margin:0;background:${color}">
    <div id="bar" style="position:absolute;top:70px;left:0;width:40px;height:40px;background:#fff"></div>
    <div id="t" style="position:absolute;top:8px;left:8px;color:#fff;font:16px monospace"></div>
    <script>
      const bar = document.getElementById('bar');
      const t = document.getElementById('t');
      let x = 0;
      const start = performance.now();
      (function tick() {
        const elapsed = (performance.now() - start) / 1000;
        x = (x + 4) % 280;
        bar.style.left = x + 'px';
        t.textContent = '${name} ' + elapsed.toFixed(1) + 's';
        if (elapsed < ${seconds}) requestAnimationFrame(tick);
      })();
    </script></body></html>`);
  await page.waitForTimeout(seconds * 1000 + 300);
  const videoPath = await page.video().path();
  await context.close();
  fs.mkdirSync(MEDIA, { recursive: true });
  const dest = path.join(MEDIA, `${name}.webm`);
  fs.copyFileSync(videoPath, dest);
  fs.rmSync(dir, { recursive: true, force: true });
  return dest;
}

async function ensureMedia(browser) {
  fs.mkdirSync(TMP, { recursive: true });
  fs.mkdirSync(MEDIA_ALT, { recursive: true });
  const need = ["a", "b", "c"].filter((n) => !fs.existsSync(path.join(MEDIA, `${n}.webm`)));
  if (need.length) {
    const specs = { a: [8, "#1e3c8c"], b: [11, "#8c3c28"], c: [14, "#286c3c"] };
    for (const name of need) {
      await recordClip(browser, name, specs[name][0], specs[name][1]);
    }
  }
  const alt = path.join(MEDIA_ALT, "a.webm");
  if (!fs.existsSync(alt)) fs.copyFileSync(path.join(MEDIA, "a.webm"), alt);
  for (const n of ["sub-a", "sub-b"]) {
    const f = path.join(MEDIA, `${n}.vtt`);
    if (!fs.existsSync(f)) {
      fs.writeFileSync(f, `WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n${n}\n`);
    }
  }
}

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  -- " + detail : ""}`);
}

async function waitMetadata(page) {
  await page.waitForFunction(() => {
    const v = document.getElementById("video-player");
    return v && v.readyState >= 1 && v.duration > 0;
  }, { timeout: 15000 });
}

async function seek(page, fraction) {
  await page.evaluate((f) => {
    const v = document.getElementById("video-player");
    v.pause();
    v.currentTime = v.duration * f;
    v.dispatchEvent(new Event("timeupdate"));
  }, fraction);
  await page.waitForFunction((f) => {
    const v = document.getElementById("video-player");
    return v.readyState >= 1 && Math.abs(v.currentTime - v.duration * f) < 0.5;
  }, fraction, { timeout: 15000 });
}

async function currentTime(page) {
  return page.evaluate(() => document.getElementById("video-player").currentTime);
}

async function playUrl(page, url) {
  await page.selectOption("#video-load-type", "url");
  await page.fill("#video-url", url);
  await page.click("#play-button");
}

async function waitRestored(page) {
  await page.waitForFunction(() => {
    return typeof state !== "undefined" && state.progressRestored &&
      document.getElementById("video-player").readyState >= 1;
  }, { timeout: 15000 });
  await page.evaluate(() => document.getElementById("video-player").pause());
  await page.waitForTimeout(200);
}

async function main() {
  const server = await serve();
  const browser = await chromium.launch({
    headless: true,
    args: ["--autoplay-policy=no-user-gesture-required"],
  });
  const context = await browser.newContext({ serviceWorkers: "block" });
  context.on("page", (pg) => pg.on("pageerror", (e) => {
    // Blocking the service worker makes its registration reject; that is
    // expected in this harness and unrelated to the switch-source logic.
    if (/serviceWorker|'waiting'|'installing'|navigator\.serviceWorker/.test(e.message)) return;
    console.log("PAGE ERROR:", e.message);
  }));

  await ensureMedia(browser);

  const p = await context.newPage();
  await p.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: "load" });
  await p.evaluate(async () => {
    localStorage.clear();
    if (navigator.serviceWorker) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
  });
  await p.reload({ waitUntil: "load" });

  const base = `http://127.0.0.1:${PORT}/media`;
  const base2 = `http://127.0.0.1:${PORT}`;
  const urlA = `${base}/a.webm`;
  const urlB = `${base}/b.webm`;

  // --- 1: A -> B writes back A, B resumes its own ---
  await playUrl(p, urlA);
  await waitMetadata(p);
  await seek(p, 0.5);
  const aHalf = await currentTime(p);
  await playUrl(p, urlB);
  await waitMetadata(p);
  await seek(p, 0.25);
  await p.waitForTimeout(300);

  let recent = await p.evaluate(() => JSON.parse(localStorage.getItem("recentVideos") || "[]"));
  const aEntry = recent.find((x) => x.video === urlA);
  check("switch A->B writes back A progress (~50%)", aEntry && aEntry.progress >= 48 && aEntry.progress <= 52, `progress=${aEntry && aEntry.progress}`);
  check("recent keyed by video address has A and B", !!recent.find((x) => x.video === urlA) && !!recent.find((x) => x.video === urlB));

  await playUrl(p, urlA);
  await waitRestored(p);
  const resumedA = await currentTime(p);
  check("A resumes at its own ~50% after switching back", Math.abs(resumedA - aHalf) < 1.0, `resumed=${resumedA.toFixed(2)} expected≈${aHalf.toFixed(2)}`);

  recent = await p.evaluate(() => JSON.parse(localStorage.getItem("recentVideos") || "[]"));
  const bEntry = recent.find((x) => x.video === urlB);
  check("B keeps its own progress (not A's)", bEntry && bEntry.progress >= 23 && bEntry.progress <= 30, `progress=${bEntry && bEntry.progress}`);

  // --- 2: same title, different address do not collide ---
  await p.evaluate(() => localStorage.setItem("recentVideos", "[]"));
  await p.reload({ waitUntil: "load" });
  await playUrl(p, `${base}/a.webm`);
  await waitMetadata(p);
  await seek(p, 0.6);
  await playUrl(p, `${base2}/media-alt/a.webm`);
  await waitMetadata(p);
  await seek(p, 0.1);
  recent = await p.evaluate(() => JSON.parse(localStorage.getItem("recentVideos") || "[]"));
  const sameTitle = recent.filter((x) => x.title === "a.webm");
  check("same title + different address -> 2 separate entries", sameTitle.length === 2, `entries=${JSON.stringify(sameTitle.map((x) => [x.video, x.progress]))}`);

  // --- 3: rapid consecutive playVideo calls (race) ---
  await p.evaluate((b) => {
    const data = [
      { title: "a.webm", video: `${b}/media/a.webm`, videoType: "url", subtitle: "", subtitleType: "url", progress: 80 },
      { title: "b.webm", video: `${b}/media/b.webm`, videoType: "url", subtitle: "", subtitleType: "url", progress: 20 },
      { title: "c.webm", video: `${b}/media/c.webm`, videoType: "url", subtitle: "", subtitleType: "url", progress: 60 },
    ];
    localStorage.setItem("recentVideos", JSON.stringify(data));
  }, base2);
  await p.reload({ waitUntil: "load" });
  await p.evaluate((b) => {
    playVideo(`${b}/media/a.webm`, "", "a.webm", "url", "url");
    playVideo(`${b}/media/b.webm`, "", "b.webm", "url", "url");
    playVideo(`${b}/media/c.webm`, "", "c.webm", "url", "url");
  }, base2);
  await waitRestored(p);
  const racedTime = await currentTime(p);
  const racedDuration = await p.evaluate(() => document.getElementById("video-player").duration);
  const racedSrc = await p.evaluate(() => state.currentVideo);
  check("rapid switch ends on C", racedSrc === `${base2}/media/c.webm`, `src=${racedSrc}`);
  const cTarget = racedDuration * 0.6;
  const aTarget = racedDuration * 0.8;
  check("rapid switch restores only last request (C @60%)",
    Math.abs(racedTime - cTarget) < 1.0 && Math.abs(racedTime - aTarget) > Math.abs(racedTime - cTarget),
    `time=${racedTime.toFixed(2)} Ctarget=${cTarget.toFixed(2)} Atarget=${aTarget.toFixed(2)}`);

  // --- 4: local files, blob release ---
  await p.evaluate(() => localStorage.setItem("recentVideos", "[]"));
  await p.reload({ waitUntil: "load" });

  const revoked = [];
  await p.exposeFunction("__recordRevoked", (u) => revoked.push(u));
  await p.evaluate(() => {
    const origRevoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = function (u) {
      window.__recordRevoked(u);
      return origRevoke(u);
    };
  });

  const setLocalFiles = async (videoName, subtitleName) => {
    await p.selectOption("#video-load-type", "local");
    await p.setInputFiles("#video-file", path.join(MEDIA, videoName));
    if (subtitleName) {
      await p.selectOption("#subtitle-load-type", "local");
      await p.setInputFiles("#subtitle-file", path.join(MEDIA, subtitleName));
    } else {
      await p.selectOption("#subtitle-load-type", "url");
      await p.fill("#subtitle-url", "");
    }
  };

  await setLocalFiles("a.webm", "sub-a.vtt");
  await p.click("#play-button");
  await waitMetadata(p);
  await seek(p, 0.4);
  await p.waitForTimeout(200);
  const firstVideoBlob = await p.evaluate(() => state.currentVideo);
  const firstSubtitleBlob = await p.evaluate(() => state.currentSubtitle || "");
  check("local playback uses blob: video URL", firstVideoBlob.startsWith("blob:"), firstVideoBlob);
  check("local subtitle uses blob: URL", firstSubtitleBlob.startsWith("blob:"), firstSubtitleBlob);

  await setLocalFiles("b.webm", "sub-b.vtt");
  await p.click("#play-button");
  await waitMetadata(p);
  await p.waitForTimeout(300);
  const secondVideoBlob = await p.evaluate(() => state.currentVideo);
  const secondSubtitleBlob = await p.evaluate(() => state.currentSubtitle || "");
  check("local switch revokes old video blob", revoked.includes(firstVideoBlob), `revoked=${JSON.stringify(revoked)}`);
  check("local switch revokes old subtitle blob", revoked.includes(firstSubtitleBlob), `revoked=${JSON.stringify(revoked)}`);
  check("local switch keeps new video blob alive (not revoked)", !revoked.includes(secondVideoBlob));
  check("local switch keeps new subtitle blob alive (not revoked)", !revoked.includes(secondSubtitleBlob));

  // --- 5: local recent click prompts reselect; URL click fills the field ---
  await p.evaluate(() => {
    window.__alerts = [];
    const orig = window.showAlert;
    window.showAlert = function (text, opts) {
      window.__alerts.push(text);
      return orig.call(this, text, opts);
    };
  });
  await p.evaluate(() => {
    const items = [...document.querySelectorAll("#recent-items .recent-title")];
    const local = items.find((el) => el.querySelector(".local-tag"));
    if (local) local.click();
  });
  await p.waitForTimeout(200);
  const alerts = await p.evaluate(() => window.__alerts || []);
  check("local recent click prompts reselect video", alerts.some((a) => /reselect the local video/i.test(a)), JSON.stringify(alerts));

  await p.evaluate((b) => {
    const data = [{ title: "a.webm", video: `${b}/media/a.webm`, videoType: "url", subtitle: "", subtitleType: "url", progress: 30 }];
    localStorage.setItem("recentVideos", JSON.stringify(data));
  }, base2);
  await p.reload({ waitUntil: "load" });
  await p.evaluate(() => document.querySelector("#recent-items .recent-title").click());
  await p.waitForTimeout(150);
  const urlInput = await p.inputValue("#video-url");
  check("URL recent click fills URL field", urlInput.endsWith("/media/a.webm"), urlInput);

  // --- 6: stale metadata must not move the playhead ---
  await p.evaluate((b) => {
    const data = [
      { title: "a.webm", video: `${b}/media/a.webm`, videoType: "url", subtitle: "", subtitleType: "url", progress: 90 },
      { title: "b.webm", video: `${b}/media/b.webm`, videoType: "url", subtitle: "", subtitleType: "url", progress: 10 },
    ];
    localStorage.setItem("recentVideos", JSON.stringify(data));
  }, base2);
  await p.reload({ waitUntil: "load" });
  await p.evaluate((b) => {
    playVideo(`${b}/media/a.webm`, "", "a.webm", "url", "url");
    playVideo(`${b}/media/b.webm`, "", "b.webm", "url", "url");
  }, base2);
  await waitRestored(p);
  const finalSrc = await p.evaluate(() => state.currentVideo);
  const finalTime = await currentTime(p);
  const finalDur = await p.evaluate(() => document.getElementById("video-player").duration);
  const bTarget = finalDur * 0.1;
  const aTarget2 = finalDur * 0.9;
  check("stale A metadata does not override final B",
    finalSrc.endsWith("/media/b.webm") &&
    Math.abs(finalTime - bTarget) < 1.0 &&
    Math.abs(finalTime - aTarget2) > Math.abs(finalTime - bTarget),
    `src=${finalSrc} time=${finalTime.toFixed(2)} Btarget=${bTarget.toFixed(2)} Atarget=${aTarget2.toFixed(2)}`);

  // --- 6b: manual seek during restore must win over the saved position ---
  await p.evaluate((b) => {
    localStorage.setItem("recentVideos", JSON.stringify([
      { title: "a.webm", video: `${b}/media/a.webm`, videoType: "url", subtitle: "", subtitleType: "url", progress: 0 },
    ]));
  }, base2);
  await p.reload({ waitUntil: "load" });
  await p.evaluate((b) => playVideo(`${b}/media/a.webm`, "", "a.webm", "url", "url"), base2);
  await p.waitForFunction(() => {
    const v = document.getElementById("video-player");
    return v.readyState >= 1 && v.duration > 0;
  }, { timeout: 15000 });
  // Immediately drag the playhead far from the saved 0%; restore must not pull it back.
  await p.evaluate(() => {
    const v = document.getElementById("video-player");
    v.pause();
    v.currentTime = v.duration * 0.5;
  });
  await p.waitForFunction(() => {
    const v = document.getElementById("video-player");
    return Math.abs(v.currentTime - v.duration * 0.5) < 0.5;
  }, { timeout: 15000 });
  await p.waitForTimeout(500);
  await p.evaluate(() => document.getElementById("video-player").pause());
  const manualTime = await currentTime(p);
  const manualDur = await p.evaluate(() => document.getElementById("video-player").duration);
  check("manual seek during restore is not overridden",
    Math.abs(manualTime - manualDur * 0.5) < 1.0,
    `time=${manualTime.toFixed(2)} expected≈${(manualDur * 0.5).toFixed(2)}`);

  // --- 7: real rapid clicks on recent entries + Play ---
  await p.evaluate((b) => {
    const data = [
      { title: "a.webm", video: `${b}/media/a.webm`, videoType: "url", subtitle: "", subtitleType: "url", progress: 75 },
      { title: "b.webm", video: `${b}/media/b.webm`, videoType: "url", subtitle: "", subtitleType: "url", progress: 15 },
      { title: "c.webm", video: `${b}/media/c.webm`, videoType: "url", subtitle: "", subtitleType: "url", progress: 55 },
    ];
    localStorage.setItem("recentVideos", JSON.stringify(data));
  }, base2);
  await p.reload({ waitUntil: "load" });
  await p.evaluate(() => {
    const byName = (name) => [...document.querySelectorAll("#recent-items .recent-title")]
      .find((el) => el.textContent.trim().startsWith(name));
    byName("a.webm").click();
    document.getElementById("play-button").click();
    byName("c.webm").click();
    document.getElementById("play-button").click();
  });
  await waitRestored(p);
  const clickSrc = await p.evaluate(() => state.currentVideo);
  const clickTime = await currentTime(p);
  const clickDur = await p.evaluate(() => document.getElementById("video-player").duration);
  const cClick = clickDur * 0.55;
  const aClick = clickDur * 0.75;
  check("rapid real clicks end on last entry (C)", clickSrc.endsWith("/media/c.webm"), `src=${clickSrc}`);
  check("rapid real clicks restore last entry's own progress",
    Math.abs(clickTime - cClick) < 1.0 && Math.abs(clickTime - aClick) > Math.abs(clickTime - cClick),
    `time=${clickTime.toFixed(2)} Ctarget=${cClick.toFixed(2)} Atarget=${aClick.toFixed(2)}`);

  // --- 8: storage keys, 30 cap, export/import format ---
  const capInfo = await p.evaluate((b) => {
    localStorage.setItem("recentVideos", "[]");
    for (let i = 0; i < 35; i++) {
      saveRecent(`v${i}.webm`, `${b}/media/v${i}.webm`, "url", "", "url");
    }
    const stored = JSON.parse(localStorage.getItem("recentVideos"));
    saveRecent("v34.webm", `${b}/media/v34.webm`, "url", "", "url");
    const afterResave = JSON.parse(localStorage.getItem("recentVideos"));
    return {
      keys: Object.keys(stored[0]),
      count: stored.length,
      newest: stored[0].video,
      oldest: stored[stored.length - 1].video,
      resaveCount: afterResave.length,
      resaveTop: afterResave[0].video,
      unique: new Set(stored.map((x) => x.video)).size,
    };
  }, base2);
  check("recent storage keys unchanged", JSON.stringify(capInfo.keys) === JSON.stringify(["title", "video", "videoType", "subtitle", "subtitleType", "progress"]), JSON.stringify(capInfo.keys));
  check("recent list capped at 30 via saveRecent", capInfo.count === 30, `count=${capInfo.count}`);
  check("cap keeps newest, drops oldest", capInfo.newest.endsWith("/v34.webm") && capInfo.oldest.endsWith("/v5.webm") && capInfo.unique === 30, `newest=${capInfo.newest} oldest=${capInfo.oldest} unique=${capInfo.unique}`);
  check("re-saving same address dedupes (no duplicate)", capInfo.resaveCount === 30 && capInfo.resaveTop.endsWith("/v34.webm"), `count=${capInfo.resaveCount} top=${capInfo.resaveTop}`);

  const importInfo = await p.evaluate(async (b) => {
    const good = [
      { title: "a.webm", video: `${b}/media/a.webm`, videoType: "url", subtitle: "", subtitleType: "url", progress: 42 },
      { title: "loc.webm", video: "blob:stale", videoType: "local", subtitle: "", subtitleType: "url", progress: 7 },
    ];
    const applyImport = (json) => new Promise((resolve) => {
      const input = document.getElementById("recent-file");
      const file = new File([json], "import.json", { type: "application/json" });
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      const prev = window.showAlert;
      let alertText = null;
      window.showAlert = (text) => { alertText = text; return Promise.resolve(); };
      input.dispatchEvent(new Event("change"));
      const poll = setInterval(() => {
        if (alertText !== null) {
          clearInterval(poll);
          window.showAlert = prev;
          resolve(alertText);
        }
      }, 20);
    });
    const goodAlert = await applyImport(JSON.stringify(good));
    const afterGood = JSON.parse(localStorage.getItem("recentVideos") || "[]");
    const badAlert = await applyImport(JSON.stringify({ not: "an array" }));
    const afterBad = JSON.parse(localStorage.getItem("recentVideos") || "[]");
    return { goodAlert, afterGood, badAlert, afterBad };
  }, base2);
  check("import accepts valid export file", /imported successfully/i.test(importInfo.goodAlert) && importInfo.afterGood.length === 2, importInfo.goodAlert);
  check("import preserves entry shape", importInfo.afterGood[0] && Object.keys(importInfo.afterGood[0]).sort().join(",") === "progress,subtitle,subtitleType,title,video,videoType", JSON.stringify(importInfo.afterGood[0]));
  check("import rejects invalid payload without wiping data", /invalid/i.test(importInfo.badAlert) && importInfo.afterBad.length === 2, importInfo.badAlert);

  // --- 9: Watch Later releases the local blob URL it created ---
  const watchLater = await p.evaluate((mediaPath) => {
    return new Promise((resolve) => {
      const revoked = [];
      const created = [];
      const orig = URL.revokeObjectURL.bind(URL);
      const cOrig = URL.createObjectURL.bind(URL);
      URL.revokeObjectURL = (u) => { revoked.push(u); return orig(u); };
      URL.createObjectURL = (b) => { const u = cOrig(b); created.push(u); return u; };
      fetch(mediaPath).then((r) => r.blob()).then((blob) => {
        const file = new File([blob], "wl.webm", { type: "video/webm" });
        const dt = new DataTransfer();
        dt.items.add(file);
        document.getElementById("video-file").files = dt.files;
        document.getElementById("video-load-type").value = "local";
        document.getElementById("subtitle-load-type").value = "url";
        const prevAlert = window.showAlert;
        window.showAlert = () => Promise.resolve();
        document.getElementById("watch-later-button").click();
        setTimeout(() => {
          window.showAlert = prevAlert;
          URL.revokeObjectURL = orig;
          URL.createObjectURL = cOrig;
          resolve({ created, revoked });
        }, 150);
      });
    });
  }, `${base2}/media/a.webm`);
  check("Watch Later creates then revokes its local blob URL",
    watchLater.created.length > 0 && watchLater.created.every((u) => watchLater.revoked.includes(u)),
    JSON.stringify(watchLater));

  await browser.close();
  server.close();

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
