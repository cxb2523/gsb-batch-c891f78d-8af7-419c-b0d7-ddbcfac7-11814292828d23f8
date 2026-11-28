import { proxy, subscribe } from "valtio";

export interface State {
  intro: boolean;
  color: string;
  isLogoTexture: boolean;
  isFullTexture: boolean;
  logoDecal: string;
  fullDecal: string;
}

const STORAGE_KEY = "tshirt-customizer-v1";

const DEFAULT_LOGO_DECAL = "/threejs.png";
const DEFAULT_FULL_DECAL = "/full-texture.jpg";

const defaults: State = {
  intro: true, // are we on home page?
  color: "#EFBD48", // color of t-shirt
  isLogoTexture: true, // are we showing logo on t-shirt?
  isFullTexture: false, // full textures
  logoDecal: DEFAULT_LOGO_DECAL, // t-shirt logo image
  fullDecal: DEFAULT_FULL_DECAL, // t-shirt full texture image
};

type DecalProperty = "logoDecal" | "fullDecal";

const DECAL_PROPERTIES: readonly DecalProperty[] = ["logoDecal", "fullDecal"];

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

/**
 * Blob URLs only live for the document that created them, so a value restored
 * from localStorage can never point at a living blob after a reload. Treat
 * them as invalid instead of handing them to the texture loader.
 */
const isRestorableDecalUrl = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();
  return normalized.length > 0 && !normalized.startsWith("blob:");
};

const parseSavedState = (raw: string): Partial<State> | null => {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;

    const saved = parsed as Record<string, unknown>;
    const next: Partial<State> = {};

    if (typeof saved.intro === "boolean") next.intro = saved.intro;
    if (isNonEmptyString(saved.color)) next.color = saved.color;
    if (typeof saved.isLogoTexture === "boolean") {
      next.isLogoTexture = saved.isLogoTexture;
    }
    if (typeof saved.isFullTexture === "boolean") {
      next.isFullTexture = saved.isFullTexture;
    }
    if (isNonEmptyString(saved.logoDecal)) next.logoDecal = saved.logoDecal;
    if (isNonEmptyString(saved.fullDecal)) next.fullDecal = saved.fullDecal;

    return next;
  } catch {
    return null;
  }
};

type PendingDecal = {
  property: DecalProperty;
  url: string;
};

type Hydration = {
  state: Partial<State>;
  pendingDecals: PendingDecal[];
  needsPersist: boolean;
};

const loadState = (): Hydration => {
  const empty: Hydration = {
    state: {},
    pendingDecals: [],
    needsPersist: false,
  };

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return empty;

    const parsed = parseSavedState(raw);
    if (!parsed) return empty;

    const next: Partial<State> = { ...parsed };
    const pendingDecals: PendingDecal[] = [];
    let needsPersist = false;

    // Decal images are never applied synchronously: a saved URL may point at
    // a dead blob or a missing file. Keep the default until the image proves
    // it can be loaded, so the canvas never receives a broken texture.
    for (const property of DECAL_PROPERTIES) {
      const savedUrl = parsed[property];

      if (savedUrl === undefined) continue;

      delete next[property];

      if (savedUrl === defaults[property]) continue;

      if (!isRestorableDecalUrl(savedUrl)) {
        // Dead blob URL (or blank value): silently fall back to the default.
        needsPersist = true;
        continue;
      }

      pendingDecals.push({ property, url: savedUrl });
      needsPersist = true;
    }

    return { state: next, pendingDecals, needsPersist };
  } catch {
    return empty;
  }
};

const persistState = (current: State) => {
  try {
    const payload: State = {
      intro: current.intro,
      color: current.color,
      isLogoTexture: current.isLogoTexture,
      isFullTexture: current.isFullTexture,
      logoDecal: current.logoDecal,
      fullDecal: current.fullDecal,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch (error) {
    console.warn("Failed to persist customizer state to localStorage", error);
  }
};

// Default State (hydrated from localStorage when available)
const hydration = loadState();

const state = proxy<State>({
  ...defaults,
  ...hydration.state,
});

// Decal images are restored asynchronously, so while a saved image is being
// validated the in-memory state still holds the default decal. Persisting then
// would overwrite the saved URL before it has had a chance to load.
let restorePending = hydration.pendingDecals.length > 0;

subscribe(state, () => {
  if (restorePending) return;
  persistState(state);
});

const canLoadDecal = (url: string): Promise<boolean> => {
  if (typeof window === "undefined" || typeof window.Image === "undefined") {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    const image = new window.Image();
    // Match three's TextureLoader, which loads images with CORS enabled.
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image.naturalWidth > 0);
    image.onerror = () => resolve(false);
    image.src = url;
  });
};

/**
 * Restore saved decal images only after they have loaded successfully. A URL
 * that cannot be loaded falls back to the default decal, while the logo/full
 * toggles keep the values that were persisted, so switches and canvas stay in
 * sync. The sanitized state is written back so the dead URL does not come back
 * on the next visit.
 */
const restorePendingDecals = async () => {
  await Promise.all(
    hydration.pendingDecals.map(async ({ property, url }) => {
      const canLoad = await canLoadDecal(url);
      if (!canLoad) return;

      // The user may have uploaded or generated a new decal while the saved
      // one was being validated; never clobber it.
      if (state[property] !== defaults[property]) return;

      state[property] = url;
    }),
  );

  restorePending = false;

  if (hydration.needsPersist) {
    persistState(state);
  }
};

void restorePendingDecals();

export default state;
