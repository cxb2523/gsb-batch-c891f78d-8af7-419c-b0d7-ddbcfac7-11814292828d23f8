/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * A tiny DOM shim sufficient to instantiate CanvasEngine and its UI-independent
 * tools under Node. Only the pieces touched by the engine and SelectionTool are
 * implemented (event listeners, style, classList, canvas creation, rAF).
 */
import { createMockCanvas } from './mock-canvas.mjs';

export function installMockDom() {
  const rafCallbacks = new Map();
  let rafId = 1;

  const documentMock = {
    readyState: 'complete',
    body: createElement('body'),
    documentElement: createElement('html'),
    createElement(tagName) {
      const tag = String(tagName).toLowerCase();
      if (tag === 'canvas') return createMockCanvas(0, 0);
      return createElement(tag);
    },
    getElementById() {
      return null;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener() {},
    removeEventListener() {},
  };

  const windowMock = {
    devicePixelRatio: 1,
    location: { href: 'http://localhost/', search: '', protocol: 'http:' },
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame(cb) {
      const id = rafId++;
      rafCallbacks.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id) {
      rafCallbacks.delete(id);
    },
  };

  const previous = {
    document: globalThis.document,
    window: globalThis.window,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    HTMLCanvasElement: globalThis.HTMLCanvasElement,
  };

  globalThis.document = documentMock;
  globalThis.window = windowMock;
  globalThis.requestAnimationFrame = (cb) => windowMock.requestAnimationFrame(cb);
  globalThis.cancelAnimationFrame = (id) => windowMock.cancelAnimationFrame(id);
  // Layers are duck-typed; make instanceof checks against HTMLCanvasElement fail safely.
  if (typeof globalThis.HTMLCanvasElement === 'undefined') {
    globalThis.HTMLCanvasElement = class HTMLCanvasElement {};
  }

  /** Run (and clear) all pending animation frame callbacks. */
  function flushAnimationFrames(limit = 25) {
    let iterations = 0;
    while (rafCallbacks.size > 0 && iterations < limit) {
      const pending = [...rafCallbacks.entries()];
      rafCallbacks.clear();
      for (const [, cb] of pending) {
        cb(0);
      }
      iterations++;
    }
    if (iterations >= limit) {
      // Avoid infinite marching-ants loops in tests: clear the remainder.
      rafCallbacks.clear();
    }
  }

  function pendingAnimationFrames() {
    return rafCallbacks.size;
  }

  function restore() {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete globalThis[key];
      } else {
        globalThis[key] = value;
      }
    }
  }

  return { documentMock, windowMock, flushAnimationFrames, pendingAnimationFrames, restore };
}

function createElement(tagName) {
  const listeners = new Map();
  const el = {
    tagName: String(tagName).toUpperCase(),
    style: {},
    className: '',
    id: '',
    textContent: '',
    innerHTML: '',
    children: [],
    classList: {
      add() {},
      remove() {},
      toggle() {},
      contains() {
        return false;
      },
    },
    appendChild(child) {
      el.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = el.children.indexOf(child);
      if (idx !== -1) el.children.splice(idx, 1);
      return child;
    },
    remove() {},
    setAttribute() {},
    getAttribute() {
      return null;
    },
    removeAttribute() {},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) || []) fn(event);
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 800, height: 600 };
    },
    focus() {},
    click() {},
  };
  return el;
}
