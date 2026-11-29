// Lifecycle alignment between the parameter store (createParams) and the preset store
// (createPresetStore):
//
//   * every preset write first forces the parameter store's pending debounced write to disk,
//     so a preset never sits in localStorage beside stale parameter values;
//   * a storage failure rolls a save / remove / named import back instead of leaving the
//     in-memory bag half-updated;
//   * after $clear() / $stop() the preset store can no longer make the parameter store write;
//   * imports are all-or-nothing: partial payloads merge over the current state, named
//     wrappers end with current() matching the full snapshot, and anything invalid reports the
//     rejected keys without applying a single value or throwing an uncaught exception.
//
// Runs in node, where there is no FileReader, so imports go through importText() — the exact
// core importFile() drives in a browser.

import { createParams } from "../src/params.js";
import { createPresetStore, PresetImportError } from "../src/presets.js";

let failures = 0;
const check = (name, cond, extra = "") => {
  console.log(`  ${cond ? "ok  " : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
  if (!cond) failures++;
};

const DEFAULTS = { count: 100, speed: 0.5, name: "a", on: true, range: [0.2, 0.8] };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A controllable localStorage stand-in. `failing` makes every setItem throw, the way a full
// or blocked (private mode) storage does in a browser.
const disk = new Map();
let failing = false;
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key) => (disk.has(key) ? disk.get(key) : null),
    setItem: (key, value) => {
      if (failing) throw new Error("localStorage is full");
      disk.set(key, String(value));
    },
    removeItem: (key) => disk.delete(key),
  },
});
const saved = (key) => (disk.has(key) ? JSON.parse(disk.get(key)) : null);
// Each block starts from an empty disk, so blocks never see one another's keys.
const resetDisk = () => {
  disk.clear();
  failing = false;
};
const freshParams = () =>
  createParams(DEFAULTS, { storageKey: "params-key", delay: 30000 });
const freshPresets = (params, storageKey = "presets-key") =>
  createPresetStore(params, { storageKey });

// --- a save flushes the parameter store first ------------------------------------------
{
  resetDisk();
  const params = freshParams();
  const presets = freshPresets(params);

  params.count.set(7); // queued behind the long debounce; nothing on disk yet
  check("the debounce has not written yet", saved("params-key") === null,
    JSON.stringify(saved("params-key")));

  presets.save("look-1");

  const onDisk = saved("params-key");
  check("saving a preset first flushes the pending parameter write",
    onDisk !== null && onDisk.count === 7, JSON.stringify(onDisk));
  check("…and the preset lands under its own key",
    saved("presets-key")["look-1"].count === 7);
  check("the saved preset is a full snapshot of the targets",
    saved("presets-key")["look-1"].speed === 0.5 &&
      saved("presets-key")["look-1"].range.join() === "0.2,0.8");

  // the debounced write that was flushed must not fire later and clobber anything
  await wait(40);
  check("a flushed write is not re-run by the old timer", saved("params-key").count === 7);

  params.$stop();
}

// --- same storage key: the preset write cannot be overwritten by a stale debounce -------
{
  resetDisk();
  // The two stores are free to share a key; the flush-first ordering is what keeps the
  // preset write on top rather than racing the parameter write for the same slot.
  const params = createParams({ a: 1, b: 2 }, { storageKey: "shared-key", delay: 30000 });
  const presets = createPresetStore(params, { storageKey: "shared-key" });

  params.a.set(9);
  presets.save("p");
  const after = saved("shared-key");
  check("with a shared key the preset write wins, with the freshest parameters inside",
    Object.prototype.hasOwnProperty.call(after, "p") && after.p.a === 9,
    JSON.stringify(after));
  await wait(40);
  check("…and nothing overwrites it afterwards",
    Object.prototype.hasOwnProperty.call(saved("shared-key"), "p"));

  params.$stop();
}

// --- remove flushes too, and a failed write rolls back ----------------------------------
{
  resetDisk();
  const params = freshParams();
  const presets = freshPresets(params);
  params.count.set(11);
  presets.save("one");
  presets.save("two");
  check("two presets are on disk", Object.keys(saved("presets-key")).sort().join() === "one,two");

  params.count.set(12);
  presets.remove("one");
  check("remove flushes the parameters first", saved("params-key").count === 12);
  check("…and removes the preset from disk", !("one" in saved("presets-key")));
  check("…while the other preset survives", "two" in saved("presets-key"));

  failing = true;
  let threw = false;
  try {
    presets.remove("two");
  } catch (e) {
    threw = true;
  }
  failing = false;
  check("a failing remove throws", threw);
  check("…and leaves the in-memory bag untouched", presets.userNames().includes("two"),
    presets.userNames().join());
  check("…so memory and disk still agree", "two" in saved("presets-key"));

  params.$stop();
}

// --- a failed save leaves no half-updated memory state ----------------------------------
{
  resetDisk();
  const params = freshParams();
  const presets = freshPresets(params);
  params.speed.set(0.9);
  presets.save("kept");

  failing = true;
  let threw = false;
  try {
    presets.save("would-be");
  } catch (e) {
    threw = true;
  }
  failing = false;

  check("a failing save throws", threw);
  check("…the new preset is not kept in memory", !presets.userNames().includes("would-be"),
    presets.userNames().join());
  check("…the existing preset is untouched", presets.userNames().join() === "kept");
  check("…and its values were not replaced", saved("presets-key").kept.speed === 0.9);
  check("current was not advanced to the preset that failed", presets.current() !== "would-be");

  // the pending parameter flush inside the failed commit must have landed regardless
  check("the parameter flush ahead of the failed write still happened",
    saved("params-key").speed === 0.9);

  params.$stop();
}

// --- $stop(): preset operations no longer make the parameter store write ----------------
{
  resetDisk();
  const params = freshParams();
  const presets = freshPresets(params);
  params.count.set(3);
  params.$stop();

  disk.delete("params-key");
  params.count.set(4);
  presets.save("after-stop");
  check("after $stop a save writes the preset, but never the parameter key",
    saved("params-key") === null && "after-stop" in saved("presets-key"),
    JSON.stringify(saved("params-key")));

  presets.remove("after-stop");
  check("…and a remove does not either", saved("params-key") === null);

  params.$stop(); // idempotent
}

// --- $clear(): same guarantee, and the cleared key cannot come back ----------------------
{
  resetDisk();
  const params = freshParams();
  const presets = freshPresets(params);
  params.count.set(5);
  await wait(0);
  params.$clear();
  check("$clear removed the parameter save", saved("params-key") === null);

  // A later edit schedules a debounced write that must never land, and a preset save must
  // not resurrect the key through its flush.
  params.count.set(6);
  presets.save("post-clear");
  check("after $clear a preset save cannot bring the parameter key back",
    saved("params-key") === null, JSON.stringify(saved("params-key")));
  check("…while the preset itself is still written", "post-clear" in saved("presets-key"));

  await wait(40);
  check("…and the debounced write stays gone", saved("params-key") === null);

  params.$stop();
}

// --- partial imports merge; unmentioned keys keep their current values ------------------
{
  resetDisk();
  const params = freshParams();
  const presets = freshPresets(params);
  params.count.set(50);
  params.speed.set(0.25);
  params.name.set("z");

  const applied = presets.importText(JSON.stringify({ speed: 0.8 }));
  check("a bare partial import applies the keys it names", params.speed() === 0.8);
  check("…leaving every unmentioned key at its current value",
    params.count() === 50 && params.name() === "z",
    `${params.count()} ${params.name()}`);
  check("…and reports exactly the keys applied", applied.join() === "speed", applied.join());
  check("a bare import marks the state custom", presets.current() === "custom");

  params.$stop();
}

// --- a named wrapper stores the full snapshot and current() matches it -------------------
{
  resetDisk();
  const params = freshParams();
  const presets = freshPresets(params);
  params.count.set(50);
  params.speed.set(0.25);

  presets.importText(JSON.stringify({ name: "partial-look", params: { speed: 0.8 } }));

  check("the wrapper's values are applied", params.speed() === 0.8);
  check("unmentioned keys keep their values", params.count() === 50);
  check("current takes the wrapper name", presets.current() === "partial-look");

  const stored = saved("presets-key")["partial-look"];
  const snapshot = presets.snapshot();
  check("the named preset holds the FULL current snapshot, not only the imported keys",
    Object.keys(stored).sort().join() === Object.keys(snapshot).sort().join() &&
      stored.count === 50 && stored.speed === 0.8 && stored.name === "a",
    JSON.stringify(stored));
  check("…so current name and the parameter snapshot describe the same state",
    JSON.stringify(stored) === JSON.stringify(snapshot));
  check("…and the pending parameter write was flushed ahead of it",
    saved("params-key").speed === 0.8);

  // reloading it restores exactly that state
  params.speed.set(0.01);
  presets.load("partial-look");
  check("reloading the imported preset restores the snapshot",
    params.speed() === 0.8 && params.count() === 50);

  params.$stop();
}

// --- invalid imports: rejected keys reported, nothing applied, nothing thrown ------------
{
  resetDisk();
  const params = freshParams();
  const presets = freshPresets(params);
  params.count.set(50);
  params.speed.set(0.25);
  params.name.set("z");
  const before = params.$snapshot();
  const presetsBefore = JSON.stringify(saved("presets-key"));

  const expectRejected = (label, text, expected) => {
    let err;
    try {
      presets.importText(text);
    } catch (e) {
      err = e;
    }
    check(`${label}: rejects rather than throwing uncaught`, err instanceof PresetImportError);
    check(`${label}: reports the rejected keys`,
      !!err && err.rejected.join() === expected.join(),
      err ? err.rejected.join() : "(no error)");
    check(`${label}: no parameter changed`,
      JSON.stringify(params.$snapshot()) === JSON.stringify(before));
    check(`${label}: no preset was written`,
      JSON.stringify(saved("presets-key")) === presetsBefore);
  };

  expectRejected("illegal JSON", "{ not json", ["json"]);
  expectRejected("a wrong type", JSON.stringify({ speed: "fast" }), ["speed"]);
  expectRejected("an unknown key", JSON.stringify({ bogus: 1 }), ["bogus"]);
  expectRejected("one bad key among good ones",
    JSON.stringify({ count: 5, speed: "fast" }), ["speed"]);
  expectRejected("a malformed array element",
    JSON.stringify({ range: ["x", 1] }), ["range"]);
  expectRejected("a non-object payload", JSON.stringify(42), ["shape"]);
  expectRejected("an array payload", JSON.stringify([1, 2, 3]), ["shape"]);
  expectRejected("a wrapper whose params are wrong",
    JSON.stringify({ name: "n", params: { count: "no" } }), ["count"]);

  check("current is still whatever it was", presets.current() === "custom");

  params.$stop();
}

// --- a named wrapper whose preset write fails applies values but keeps bag/current honest
{
  resetDisk();
  const params = freshParams();
  const presets = freshPresets(params);
  params.count.set(5);

  failing = true;
  let err;
  try {
    presets.importText(JSON.stringify({ name: "nope", params: { speed: 0.7 } }));
  } catch (e) {
    err = e;
  }
  failing = false;

  check("a named import whose storage fails rejects", err instanceof Error);
  check("…and saves nothing under the name", !presets.userNames().includes("nope"),
    presets.userNames().join());
  check("…current stays at custom rather than naming a preset that was not saved",
    presets.current() === "custom");
  check("…the validated values were still applied", params.speed() === 0.7);

  params.$stop();
}

// --- a store without a storage key still gets the flush-first treatment ------------------
{
  resetDisk();
  const params = freshParams();
  const presets = createPresetStore(params); // in-memory presets
  params.count.set(8);
  presets.save("memory-only");
  check("an in-memory preset still triggers the parameter flush",
    saved("params-key")?.count === 8, JSON.stringify(saved("params-key")));
  check("…and is kept in memory", presets.userNames().includes("memory-only"));
  params.$stop();
}

// --- a preset apply / load still works after the lifecycle changes -----------------------
{
  resetDisk();
  const params = freshParams();
  const presets = createPresetStore(params, {
    builtin: { fast: { speed: 2 } },
    storageKey: "presets-key-2",
  });
  presets.apply("fast");
  check("builtins still apply", params.speed() === 2 && presets.current() === "fast");
  params.speed.set(0.1);
  presets.save("saved-slow");
  presets.apply("fast");
  const loaded = presets.load("saved-slow");
  check("a saved preset still loads",
    loaded.includes("speed") && params.speed() === 0.1,
    `${loaded.join()} ${params.speed()}`);
  params.$stop();
}

console.log(failures ? `\n${failures} FAILURES` : "\nall preset-lifecycle tests passed");
process.exit(failures ? 1 : 0);
