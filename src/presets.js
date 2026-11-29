// Presets: named snapshots of a parameter store. Built-in presets are partial — a preset
// says only what it changes, and everything it doesn't mention stays put. User presets are
// full snapshots kept in localStorage, and the same shape goes in and out of a JSON file.

import { signal } from "./reactive.js";
import { readStorage, writeStorage } from "./params.js";

const CUSTOM = "custom";

function download(filename, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// The error an import rejects with. `rejected` names every key that failed the schema (or the
// whole payload, under "json" / "shape"), and nothing has been applied by the time it throws.
class PresetImportError extends Error {
  constructor(message, rejected) {
    super(message);
    this.name = "PresetImportError";
    this.rejected = rejected;
  }
}

// `params` is a store from createParams. Options:
//   builtin     { name: partialParams } — curated looks, applied over the current state
//   storageKey  where user presets live; without one they last as long as the page
//   exclude     keys left out of snapshots
//   customName  the name shown once values drift from any named preset
export function createPresetStore(params, options = {}) {
  const {
    builtin = {},
    storageKey = null,
    exclude = [],
    customName = CUSTOM,
    onApply = null,
  } = options;

  const subset = params.$persisted.filter((k) => !exclude.includes(k));
  // No prototype, so a preset may be called anything, "constructor" included.
  const user = Object.assign(Object.create(null), storageKey ? readStorage(storageKey) : {});
  const own = (bag, name) => Object.prototype.hasOwnProperty.call(bag, name);

  // The name of the preset in effect. Every applied preset sets it; any other edit is the
  // app's business, but calling markCustom() from a change handler keeps it honest.
  const current = signal(customName);

  const use = (name, values, reported = name) => {
    const applied = params.$apply(values);
    current.set(name);
    if (onApply) onApply(reported, applied);
    return applied;
  };

  // Applies a mutation to the in-memory preset bag together with its localStorage write.
  //
  // The parameter store is flushed first: a slider change still waiting in its debounce has
  // to land before the preset write, otherwise the later debounce would overwrite this write
  // when the two share a key (or simply save stale values beside a fresh preset). Then the
  // bag is changed and written. A storage failure rolls the bag back to a deep copy taken
  // beforehand and rethrows, so a failed save/remove never leaves half-updated state — the
  // memory bag and the disk copy keep describing the same presets.
  const commit = (mutate) => {
    params.$flush();
    const backup = JSON.parse(JSON.stringify(user));
    mutate();
    if (storageKey && !writeStorage(storageKey, user)) {
      for (const key of Object.keys(user)) delete user[key];
      Object.assign(user, backup);
      throw new Error(`preset storage write to "${storageKey}" failed`);
    }
  };

  const store = {
    current,

    builtinNames: () => [customName, ...Object.keys(builtin)],
    userNames: () => Object.keys(user),

    snapshot: () => params.$snapshot(subset),

    // Takes a built-in or saved preset's name, or an object of values. A built-in wins a shared name.
    apply(nameOrValues) {
      if (nameOrValues === customName) return [];
      const named = typeof nameOrValues === "string";
      if (named && own(builtin, nameOrValues)) return use(nameOrValues, builtin[nameOrValues]);
      if (named) return store.load(nameOrValues);
      if (!nameOrValues) return [];
      return use(customName, nameOrValues, nameOrValues);
    },

    // A saved preset by name, whatever it is called.
    load(name) {
      return own(user, name) ? use(name, user[name]) : [];
    },

    markCustom() {
      current.set(customName);
    },

    save(name) {
      const snapshot = store.snapshot();
      commit(() => {
        user[name] = snapshot;
      });
      current.set(name);
      return user[name];
    },

    remove(name) {
      commit(() => {
        delete user[name];
      });
    },

    // Without `values` it is the saved preset of that name, or the current state.
    exportFile(name = "preset", values = own(user, name) ? user[name] : store.snapshot()) {
      download(`${name}.json`, JSON.stringify(values, null, 2));
    },

    // Text entry for importFile(), split out so it runs anywhere node can. It accepts both a
    // bare snapshot and a wrapper like { name, params } — that is what hand-written preset
    // files tend to look like. The whole payload is validated against the schema before
    // anything is applied: one unknown key or one wrong type rejects with the rejected key
    // list and leaves every parameter and the saved presets untouched.
    importText(text) {
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new PresetImportError("the file is not valid JSON", ["json"]);
      }

      // A wrapper only when `params` is itself an object of values: a store is free
      // to have parameters called `name` or `params`.
      const inner = parsed && parsed.params;
      const wrapped = !!inner && typeof inner === "object" && !Array.isArray(inner);
      const values = wrapped ? inner : parsed;
      const name = wrapped && typeof parsed.name === "string" && parsed.name ? parsed.name : null;

      const check = params.$validate(values);
      if (!check.ok) {
        throw new PresetImportError("the file does not hold an object of parameter values", ["shape"]);
      }
      if (check.rejected.length) {
        throw new PresetImportError(
          `rejected parameter keys: ${check.rejected.join(", ")}`,
          check.rejected
        );
      }

      // Validation passed first, so this cannot take only some of the keys: $apply lands
      // them in a single batch, and no preset state has been touched yet. Its debounced
      // storage write is forced out inside commit(), before the preset bag is written.
      const applied = params.$apply(values);

      if (name) {
        // A named wrapper is a "save as": the preset stored under the name is the full
        // current state, so reloading it reproduces exactly what the panel shows now and
        // current() matches the snapshot rather than only the keys the file mentioned.
        // On a storage failure commit() rolls the bag back and rethrows, and current is
        // never advanced, so no half-updated state survives.
        const snapshot = store.snapshot();
        commit(() => {
          user[name] = snapshot;
        });
        current.set(name);
      } else {
        current.set(customName);
      }
      if (onApply) onApply(name ?? values, applied);

      return applied;
    },

    // Accepts both a bare snapshot and a wrapper like { name, params }, since that's what
    // hand-written preset files tend to look like. Never rejects with an uncaught error:
    // reader failures and malformed files both come back as a rejected promise carrying the
    // rejected key list (see PresetImportError).
    importFile(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => {
          const error = reader.error;
          reject(error instanceof Error ? error : new PresetImportError("the file could not be read", ["file"]));
        };
        reader.onload = () => {
          try {
            resolve(store.importText(reader.result));
          } catch (e) {
            reject(e);
          }
        };
        reader.readAsText(file);
      });
    },

    // The full state as JSON — paste into a bug report, or back in through import.
    toJSON: () => JSON.stringify(store.snapshot(), null, 2),
  };

  return store;
}

export { PresetImportError };

// Clipboard write with a fallback for pages that aren't in a secure context, where the
// async Clipboard API simply isn't there.
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {}
    ta.remove();
    return ok;
  }
}
