/**
 * Node 25 and later define their own `localStorage` global, which is
 * `undefined` unless Node is started with `--localstorage-file`. Vitest's
 * jsdom environment leaves a global Node already has alone, so the tests saw
 * that one and not jsdom's: `localStorage.clear()` threw in every test that
 * touches storage. CI runs Node 22, which has no such global, and passed.
 *
 * Under jsdom, hand the tests jsdom's storage. Nothing to do in the `node`
 * environment, or where the global is already a real storage.
 */
const dom = (globalThis as { jsdom?: { window: Window } }).jsdom;

if (dom && !globalThis.localStorage) {
  for (const name of ["localStorage", "sessionStorage"] as const) {
    Object.defineProperty(globalThis, name, {
      value: dom.window[name],
      configurable: true,
      writable: true,
    });
  }
}
