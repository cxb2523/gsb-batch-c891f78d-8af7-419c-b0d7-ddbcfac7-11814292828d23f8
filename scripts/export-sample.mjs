/**
 * A local sample for the multi-page export fix. Builds the real export module
 * (src/client/lib/export.ts) with esbuild, then runs it against stand-in page
 * canvases so the behaviour can be inspected without a browser.
 *
 *   node scripts/export-sample.mjs
 *
 * The three scenarios from the bug report are all here:
 *   1. pages of different sizes → each PDF page keeps its own aspect ratio
 *   2. an export fired while a page is still mounting → waits, never blank
 *   3. a frame switched after mount → exports at the new size, not the old one
 */
import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const PNG_1x1 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** Bundle the export module to a temp file so its jspdf import stays lazy. */
async function loadExportModule() {
  const dir = await mkdtemp(join(tmpdir(), "opendesign-export-"));
  const outfile = join(dir, "export.mjs");
  await build({
    entryPoints: ["src/client/lib/export.ts"],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "warning",
  });
  try {
    return await import(pathToFileURL(outfile).href);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * A page canvas the way PageCanvas makes one: the backstore is the design
 * size times the device pixel ratio, and the viewport zoom is the same ratio.
 */
function pageCanvas(designWidth, designHeight, dpr = 2) {
  return {
    width: designWidth * dpr,
    height: designHeight * dpr,
    dpr,
    getZoom: () => dpr,
    requestRenderAll: () => {},
    // Fabric multiplies the backstore by this. Record the pixels it would
    // have produced so the sample can check them.
    toDataURL({ multiplier }) {
      this.exportedWidth = Math.round(this.width * multiplier);
      this.exportedHeight = Math.round(this.height * multiplier);
      return PNG_1x1;
    },
  };
}

async function main() {
  const { buildCarouselPDF, canvasDesignSize, waitForCanvases } = await loadExportModule();

  // 1. Three pages, deliberately different shapes and displays.
  const a = pageCanvas(1080, 1350, 2); // 4:5 carousel slide on a retina screen
  const b = pageCanvas(1200, 627, 1); // landscape slide on a 1x monitor
  const c = pageCanvas(1080, 1920, 3); // story slide on a 3x screen
  const pages = [a, b, c];
  const doc = await buildCarouselPDF(pages);
  console.log("1) mixed sizes:");
  for (let n = 1; n <= doc.getNumberOfPages(); n++) {
    doc.setPage(n);
    const size = canvasDesignSize(pages[n - 1]);
    console.log(
      `   page ${n}: PDF ${doc.internal.pageSize.getWidth()}x${doc.internal.pageSize.getHeight()}, ` +
        `design ${size.width}x${size.height}`,
    );
  }
  console.log(
    `   PNG pixels (2x): ${a.exportedWidth}x${a.exportedHeight}, ` +
      `${b.exportedWidth}x${b.exportedHeight}, ${c.exportedWidth}x${c.exportedHeight}`,
  );

  // 2. An export fired before the second page's canvas has registered.
  console.log("2) page not ready yet:");
  const mounted = new Map([["p1", pageCanvas(1080, 1350)]]);
  const listeners = new Set();
  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const pending = waitForCanvases(["p1", "p2"], (id) => mounted.get(id), subscribe, {
    timeoutMs: 1000,
    isReady: () => true,
  });
  setTimeout(() => {
    mounted.set("p2", pageCanvas(1200, 627));
    listeners.forEach((listener) => listener());
  }, 50);
  const waited = await pending;
  console.log(`   exported after waiting for: ${waited.map((e) => e.pageId).join(", ")}`);

  // 3. A frame switched after the canvas was mounted.
  console.log("3) frame switched then exported:");
  const switched = pageCanvas(1080, 1080);
  console.log(`   before: ${canvasDesignSize(switched).width}x${canvasDesignSize(switched).height}`);
  switched.width = 1080 * 2;
  switched.height = 1350 * 2;
  const resized = await buildCarouselPDF([switched]);
  console.log(
    `   after:  PDF ${resized.internal.pageSize.getWidth()}x${resized.internal.pageSize.getHeight()}, ` +
      `PNG ${switched.exportedWidth}x${switched.exportedHeight}`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
