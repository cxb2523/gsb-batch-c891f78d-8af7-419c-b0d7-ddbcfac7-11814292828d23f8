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

  // A preset write has to go behind any parameter write that is still queued: the parameter
  // store debounces its saves, and the two may share a storage key, so writing the preset
  // first could be overwritten a moment later by stale parameter values — or the preset's
  // own freshly applied values could be clobbered on that same key. Flushing forces whatever
  // is pending down first. $flush is a no-op once the parameter store has been $stop/$clear-ed.
  const flushParams = () => params.$flush();

  // Commits a next version of the user presets. The localStorage write happens before the
  // in-memory state is touched, so a quota error or a blocked store leaves no half-update:
  // on failure `user`, `current` and the saved presets all stay as they were. With no
  // storage key there is nothing external to keep in step, so the commit is in place.
  const commit = (next) => {
    if (storageKey && !writeStorage(storageKey, next)) return false;
    // Replace wholesale rather than mutating in place: a failed write above can never have
    // left `user` partially updated, and the stored copy stays authoritative.
    for (const name of Object.keys(user)) delete user[name];
    Object.assign(user, next);
    return true;
  };

  const use = (name, values, reported = name) => {
    const applied = params.$apply(values);
    current.set(name);
    if (onApply) onApply(reported, applied);
    return applied;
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
      // Snapshot before the flush so the preset always records what is on the signals now;
      // the flush only pushes the parameter store's pending copy of the same state.
      const snapshot = store.snapshot();
      flushParams();
      const next = { ...user, [name]: snapshot };
      if (!commit(next)) return null;
      current.set(name);
      return snapshot;
    },

    remove(name) {
      if (!own(user, name)) return;
      flushParams();
      const next = { ...user };
      delete next[name];
      if (!commit(next)) return;
    },

    // Without `values` it is the saved preset of that name, or the current state.
    exportFile(name = "preset", values = own(user, name) ? user[name] : store.snapshot()) {
      download(`${name}.json`, JSON.stringify(values, null, 2));
    },

    // The string/file-free half of importFile: takes JSON text or an already parsed value
    // and never throws. Both a bare snapshot and a wrapper like { name, params } are
    // accepted — a wrapper only when `params` is itself an object of values, since a store
    // is free to have parameters called `name` or `params`.
    //
    // Everything is validated before anything is applied: one key that does not fit the
    // schema rejects the whole import, the parameter store is not touched, and the offending
    // keys come back in `rejected`. A wrapper's stored copy is the full post-import
    // snapshot, so reloading it restores exactly the state it was saved at, and `current`
    // ends on the wrapper's name only when the whole operation committed.
    importJSON(input) {
      let parsed;
      if (typeof input === "string") {
        try {
          parsed = JSON.parse(input);
        } catch (e) {
          return { applied: [], rejected: [], error: e };
        }
      } else {
        parsed = input;
      }

      const inner = parsed && parsed.params;
      const wrapped = !!inner && typeof inner === "object" && !Array.isArray(inner);
      const values = wrapped ? inner : parsed;
      const rejected = params.$validate(values);
      if (rejected === null || rejected.length) {
        return { applied: [], rejected: rejected ?? [], error: rejected === null ? new Error("import is not an object of values") : null };
      }

      const applied = store.apply(values);
      const named = wrapped && typeof parsed.name === "string" && parsed.name !== "";

      if (named) {
        // A full snapshot taken after the apply: keys the partial import did not mention
        // keep their current values, and those are part of what the named preset restores.
        const snapshot = store.snapshot();
        flushParams();
        const next = { ...user, [parsed.name]: snapshot };
        if (!commit(next)) {
          return { applied, rejected: [], error: new Error("the preset could not be saved") };
        }
        current.set(parsed.name);
      }

      return { applied, rejected: [], error: null };
    },

    // Accepts both a bare snapshot and a wrapper like { name, params }, since that's what
    // hand-written preset files tend to look like.
    importFile(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(reader.error);
        reader.onload = () => resolve(store.importJSON(String(reader.result)));
        reader.readAsText(file);
      });
    },

    // The full state as JSON — paste into a bug report, or back in through import.
    toJSON: () => JSON.stringify(store.snapshot(), null, 2),
  };

  return store;
}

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
