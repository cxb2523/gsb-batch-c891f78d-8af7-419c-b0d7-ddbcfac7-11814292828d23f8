// The lifecycle contract between the two storage layers:
//
//   * every preset write (save / remove / a wrapped import) first flushes the parameter
//     store's pending write, so a debounced save can never land behind it or overwrite it
//     when the two share a storage key;
//   * a preset write that localStorage refuses leaves no half-updated in-memory state;
//   * after the parameter store's $stop() or $clear() a preset operation writes nothing
//     through it;
//   * imports are all-or-nothing: partial objects fill in from the current state, a wrapped
//     import makes `current` match the stored snapshot, and invalid JSON or a bad value
//     reports the rejected keys without touching any parameter.
//
// Node has no localStorage, so a stand-in is installed — one whose setItem can be told to
// throw, the way a full or blocked store does.

import { createParams } from "../src/params.js";
import { createPresetStore } from "../src/presets.js";

let failures = 0;
const check = (name, cond, extra = "") => {
  console.log(`  ${cond ? "ok  " : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
  if (!cond) failures++;
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// --- the storage stand-in ----------------------------------------------------------------
const disk = new Map();
let failWrites = false;
let setItemCalls = [];
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key) => (disk.has(key) ? disk.get(key) : null),
    setItem: (key, value) => {
      setItemCalls.push({ key, value: String(value) });
      if (failWrites) throw new Error("storage is full");
      disk.set(key, String(value));
    },
    removeItem: (key) => disk.delete(key),
  },
});
const saved = (key) => (disk.has(key) ? JSON.parse(disk.get(key)) : null);
const writesTo = (key) => setItemCalls.filter((c) => c.key === key);

const DEFAULTS = { count: 100, speed: 0.5, name: "a", on: true, range: [0.2, 0.8] };
let seq = 0;
const keys = () => {
  seq += 1;
  return { params: `p-${seq}`, presets: `s-${seq}` };
};

// --- saving flushes the parameter store first -------------------------------------------
{
  const { params: pk, presets: sk } = keys();
  const params = createParams(DEFAULTS, { storageKey: pk, delay: 40 });
  const presets = createPresetStore(params, { storageKey: sk });

  params.count.set(7);
  // No time to let the debounce land: the pending write is still queued.
  check("the debounced write has not landed yet", saved(pk) === null, JSON.stringify(saved(pk)));
  presets.save("look");

  check("saving forces the pending parameters onto localStorage", saved(pk)?.count === 7,
    JSON.stringify(saved(pk)));
  check("the preset itself is stored", saved(sk)?.look?.count === 7, JSON.stringify(saved(sk)));
  check("the parameter write happens before the preset write",
    writesTo(pk).at(-1) && writesTo(sk).at(-1) &&
      setItemCalls.indexOf(writesTo(pk).at(-1)) < setItemCalls.indexOf(writesTo(sk).at(-1)));
  params.$stop();
}

// --- a shared storage key: the preset copy is the last thing written ---------------------
{
  const { params: pk } = keys();
  const shared = pk;
  const params = createParams(DEFAULTS, { storageKey: shared, delay: 40 });
  const presets = createPresetStore(params, { storageKey: shared });

  params.speed.set(2.2);
  presets.save("shared-look");
  // If the stale debounced parameter write landed after the preset, the key would hold a
  // parameter-shaped object (`{speed:…}`) instead of the preset map.
  const onDisk = saved(shared);
  check("the preset wins the shared key", onDisk && "shared-look" in onDisk, JSON.stringify(onDisk));
  check("its snapshot carries the current parameters", onDisk?.["shared-look"]?.speed === 2.2,
    JSON.stringify(onDisk));
  params.$stop();
}

// --- removing flushes too, and only commits what survives --------------------------------
{
  const { params: pk, presets: sk } = keys();
  const params = createParams(DEFAULTS, { storageKey: pk, delay: 40 });
  const presets = createPresetStore(params, { storageKey: sk });

  presets.save("one");
  presets.save("two");
  params.count.set(11);
  presets.remove("one");

  check("removing flushes the parameters first", saved(pk)?.count === 11, JSON.stringify(saved(pk)));
  check("the removed preset is gone from storage", saved(sk) && !("one" in saved(sk)));
  check("…and the other preset stays", "two" in saved(sk), JSON.stringify(saved(sk)));
  check("the in-memory list matches storage", presets.userNames().join() === "two",
    presets.userNames().join());
  params.$stop();
}

// --- a refused save leaves no half-updated state -----------------------------------------
{
  const { params: pk, presets: sk } = keys();
  const params = createParams(DEFAULTS, { storageKey: pk, delay: 40 });
  const presets = createPresetStore(params, { storageKey: sk });
  presets.save("safe");

  const beforeNames = presets.userNames().join();
  const beforeDisk = JSON.stringify(saved(sk));
  const beforeCurrent = presets.current();
  params.speed.set(3);

  failWrites = true;
  const result = presets.save("blocked");
  failWrites = false;

  check("a refused save reports null", result === null, String(result));
  check("…leaves the in-memory presets untouched", presets.userNames().join() === beforeNames,
    presets.userNames().join());
  check("…leaves localStorage untouched", JSON.stringify(saved(sk)) === beforeDisk);
  check("…and does not move current", presets.current() === beforeCurrent, presets.current());

  // The same guarantee for remove().
  const removeThrew = (() => {
    failWrites = true;
    try {
      presets.remove("safe");
      return false;
    } finally {
      failWrites = false;
    }
  })();
  check("remove never throws", !removeThrew);
  check("a refused remove keeps the preset in memory", presets.userNames().includes("safe"));
  check("…and on disk", "safe" in saved(sk), JSON.stringify(saved(sk)));
  params.$stop();
}

// --- $stop(): preset operations no longer write the parameter store ----------------------
{
  const { params: pk, presets: sk } = keys();
  const params = createParams(DEFAULTS, { storageKey: pk, delay: 40 });
  const presets = createPresetStore(params, { storageKey: sk });

  params.count.set(3);
  params.$stop();
  disk.delete(pk); // nothing the teardown left behind should count

  params.speed.set(4); // would normally schedule a write
  presets.save("after-stop");
  check("after $stop a save writes no parameters", saved(pk) === null, JSON.stringify(saved(pk)));
  check("…but the preset itself is still saved", saved(sk)?.["after-stop"]?.speed === 4,
    JSON.stringify(saved(sk)));

  params.count.set(5);
  presets.remove("after-stop");
  check("after $stop a remove writes no parameters", saved(pk) === null, JSON.stringify(saved(pk)));
  await wait(70);
  check("…and no debounced write lands later either", saved(pk) === null, JSON.stringify(saved(pk)));
}

// --- $clear(): same silence, plus the save is gone ---------------------------------------
{
  const { params: pk, presets: sk } = keys();
  const params = createParams(DEFAULTS, { storageKey: pk, delay: 40 });
  const presets = createPresetStore(params, { storageKey: sk });

  params.count.set(8);
  await wait(70);
  check("the change was saved before the clear", saved(pk)?.count === 8);
  params.$clear();
  check("$clear removes the save", saved(pk) === null, JSON.stringify(saved(pk)));

  params.speed.set(9);
  presets.save("after-clear");
  check("after $clear a save writes no parameters", saved(pk) === null, JSON.stringify(saved(pk)));
  check("the preset is still written to its own key", saved(sk)?.["after-clear"] !== undefined);
  await wait(70);
  check("…and nothing recreates the cleared save later", saved(pk) === null, JSON.stringify(saved(pk)));
}

// --- partial imports keep unmentioned keys, and match the snapshot ------------------------
{
  const { params: pk, presets: sk } = keys();
  const params = createParams(DEFAULTS, { storageKey: pk, delay: 40 });
  const presets = createPresetStore(params, { storageKey: sk });

  params.count.set(42);
  params.speed.set(1.25);
  params.name.set("starting");

  const result = presets.importJSON(JSON.stringify({ name: "partial", speed: 2.5 }));
  check("a bare partial import applies its keys",
    params.name() === "partial" && params.speed() === 2.5);
  check("…and leaves unmentioned keys at their current value", params.count() === 42,
    String(params.count()));
  check("it reports the applied keys", result.applied.join() === "name,speed", result.applied.join());
  check("…and no rejections or errors", result.rejected.length === 0 && result.error === null);

  // A wrapper with a name stores the FULL post-import snapshot.
  params.count.set(70); // a pending debounced parameter write, which the import must flush first
  const flushBefore = setItemCalls.length;
  const wrapped = presets.importJSON(
    JSON.stringify({ name: "wrapped", params: { count: 77 } })
  );
  check("a wrapped import flushes pending parameters before writing the preset",
    setItemCalls.findIndex((c, i) => i >= flushBefore && c.key === pk) !== -1 &&
      setItemCalls.findIndex((c, i) => i >= flushBefore && c.key === sk) >
        setItemCalls.findIndex((c, i) => i >= flushBefore && c.key === pk),
    `disk params: ${JSON.stringify(saved(pk))}`);
  check("a wrapped import applies its inner values", params.count() === 77);
  check("unmentioned keys still hold their current values",
    params.speed() === 2.5 && params.name() === "partial",
    `${params.speed()} ${params.name()}`);
  check("current takes the wrapper name", presets.current() === "wrapped");
  const stored = saved(sk)?.wrapped;
  check("the stored preset is the full current snapshot",
    stored && stored.count === 77 && stored.speed === 2.5 && stored.name === "partial",
    JSON.stringify(stored));
  check("the result reports what was applied", wrapped.applied.join() === "count",
    wrapped.applied.join());

  // Reloading it must restore exactly the state the snapshot was taken at.
  params.count.set(1);
  params.speed.set(0.01);
  presets.load("wrapped");
  check("loading the saved wrapper restores the whole snapshot",
    params.count() === 77 && params.speed() === 2.5 && params.name() === "partial",
    `${params.count()} ${params.speed()} ${params.name()}`);
  check("…and current matches it", presets.current() === "wrapped");
  params.$stop();
}

// --- invalid imports change nothing and report the rejected keys --------------------------
{
  const { params: pk, presets: sk } = keys();
  const params = createParams(DEFAULTS, { storageKey: pk, delay: 40 });
  const presets = createPresetStore(params, { storageKey: sk });
  params.count.set(42);
  params.speed.set(1.25);
  params.name.set("starting");
  const snapshotBefore = JSON.stringify(params.$snapshot());
  const currentBefore = presets.current();
  const diskBefore = JSON.stringify(saved(sk));

  // 1. Malformed JSON: rejected list, an error, no throw, nothing applied.
  let bad = presets.importJSON("{not json");
  check("malformed JSON does not throw and returns an error", bad.error !== null &&
    bad.applied.length === 0 && bad.rejected.length === 0, String(bad.error));
  check("…and no parameter moved", JSON.stringify(params.$snapshot()) === snapshotBefore);
  check("…and current is untouched", presets.current() === currentBefore);

  // 2. A value of the wrong type and an unknown key: the whole import is refused.
  bad = presets.importJSON(JSON.stringify({ speed: "fast", nope: 1, count: 9 }));
  check("bad entries come back as rejected keys", bad.rejected.join() === "speed,nope",
    bad.rejected.join());
  check("nothing is applied on a partial mismatch, good keys included", bad.applied.length === 0);
  check("the parameters are exactly as before", JSON.stringify(params.$snapshot()) === snapshotBefore);
  check("current is still untouched", presets.current() === currentBefore);
  check("no preset was written", JSON.stringify(saved(sk)) === diskBefore);

  // 3. A wrapped file whose inner params fail validation is refused wholesale.
  bad = presets.importJSON(JSON.stringify({ name: "never", params: { count: "lots" } }));
  check("a bad wrapper reports the inner rejected key", bad.rejected.join() === "count",
    bad.rejected.join());
  check("…applies nothing", bad.applied.length === 0);
  check("…saves nothing under the wrapper name",
    saved(sk) === null || !("never" in saved(sk)), JSON.stringify(saved(sk)));
  check("…and does not move current", presets.current() === currentBefore);

  // 4. Structural junk: arrays, primitives, null.
  for (const junk of ["[1,2,3]", "42", "null", '"hello"']) {
    const r = presets.importJSON(junk);
    check(`non-object input (${junk}) is refused without applying anything`,
      r.applied.length === 0 && r.rejected.length === 0 && r.error !== null);
  }
  check("after every bad import the parameters are still unchanged",
    JSON.stringify(params.$snapshot()) === snapshotBefore);
  params.$stop();
}

// --- a wrapped import refuses to save when storage fails, and says so ---------------------
{
  const { params: pk, presets: sk } = keys();
  const params = createParams(DEFAULTS, { storageKey: pk, delay: 40 });
  const presets = createPresetStore(params, { storageKey: sk });
  const currentBefore = presets.current();

  failWrites = true;
  const result = presets.importJSON(JSON.stringify({ name: "blocked", params: { count: 5 } }));
  failWrites = false;

  check("the values still apply", params.count() === 5);
  check("the failed save is reported", result.error !== null && !("blocked" in (saved(sk) || {})));
  check("no half-saved preset exists in memory", !presets.userNames().includes("blocked"));
  check("current does not claim a preset that was not saved", presets.current() === currentBefore,
    presets.current());
  params.$stop();
}

// --- importFile goes through the same path ------------------------------------------------
{
  const { params: pk, presets: sk } = keys();
  const params = createParams(DEFAULTS, { storageKey: pk, delay: 40 });
  const presets = createPresetStore(params, { storageKey: sk });

  // A minimal File stand-in: importFile only needs the text read back through FileReader.
  class FakeFile {
    constructor(text) { this.text = text; }
  }
  globalThis.FileReader = class {
    readAsText(file) {
      // Deferred, like the real reader's onload callback.
      setTimeout(() => {
        this.result = file.text;
        this.onload?.();
      }, 0);
    }
  };

  const good = await presets.importFile(new FakeFile(JSON.stringify({ name: "from-file", params: { count: 6 } })));
  check("importFile resolves with the structured result",
    good.applied.join() === "count" && good.error === null, JSON.stringify(good));
  check("…and current follows the wrapper name", presets.current() === "from-file");

  const bad = await presets.importFile(new FakeFile("nope {"));
  check("importFile never rejects on bad JSON", bad.error !== null && bad.applied.length === 0);
  params.$stop();
}

// --- a store without storage keeps working, just without the commit machinery --------------
{
  const params = createParams(DEFAULTS);
  const presets = createPresetStore(params);
  const saved = presets.save("memory-only");
  check("a keyless save still returns the snapshot", saved && saved.count === 100);
  check("…and keeps the preset in memory", presets.userNames().includes("memory-only"));
  presets.remove("memory-only");
  check("a keyless remove works", !presets.userNames().includes("memory-only"));

  const result = presets.importJSON(JSON.stringify({ name: "x", params: { count: 3 } }));
  check("a keyless wrapped import applies and names the preset",
    result.error === null && presets.current() === "x" && params.count() === 3);
}

console.log(failures ? `\n${failures} FAILURES` : "\nall preset lifecycle tests passed");
process.exit(failures ? 1 : 0);
