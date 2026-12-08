// In-memory cache of what the popup loaded, so reopening a file is instant. Memory only: nothing is written to disk.
// It lives on globalThis so every popup (and the tree) of this mod shares one copy. The popup's reload button bypasses it.
const MAX_ENTRIES = 40;
// Bump the number when the shape of a cached entry changes: the app keeps this memory across mod reloads.
const store = (globalThis.__vdiFsViewCache3 ??= new Map());

export const cacheKey = (root, spec, path, mark, kind) =>
  `${root}\0${spec.kind === "commit" ? spec.sha : spec.kind === "base" ? `base:${spec.ref}` : "work"}\0${path}\0${spec.kind === "work" ? mark ?? "" : ""}\0${kind}`;

export function cacheGet(key) {
  const v = store.get(key);
  if (v) { store.delete(key); store.set(key, v); }   // most recently used goes last
  return v;
}

export function cachePut(key, value) {
  store.set(key, value);
  while (store.size > MAX_ENTRIES) store.delete(store.keys().next().value);
}

/** Drops every entry whose key starts with prefix. */
export function cacheDrop(prefix) {
  for (const k of [...store.keys()]) if (k.startsWith(prefix)) store.delete(k);
}
