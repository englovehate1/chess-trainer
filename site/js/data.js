// Loads the opening data built by pipeline/merge_trees.py.
// Positions are keyed by EPD (FEN without the move counters) and split into
// shards by fnv1a32(epd) % meta.shards, the same hash the pipeline uses.

const BASE = 'data/';
let meta = null;
let names = {};
const shardCache = new Map(); // index -> Promise<object>

export function fnv1a32(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export async function init() {
  const r = await fetch(BASE + 'meta.json');
  if (!r.ok) throw new Error('No opening data found');
  meta = await r.json();
  fetch(BASE + 'names.json').then(r => r.ok ? r.json() : {}).then(n => { names = n; }).catch(() => {});
  return meta;
}

export const getMeta = () => meta;
export const nameOf = epd => names[epd] || null;
export const namesReady = async () => {
  if (Object.keys(names).length) return;
  const r = await fetch(BASE + 'names.json');
  if (r.ok) names = await r.json();
};

function shard(i) {
  if (!shardCache.has(i)) {
    const p = fetch(`${BASE}shards/${String(i).padStart(3, '0')}.json`)
      .then(r => (r.ok ? r.json() : {}))
      .catch(() => { shardCache.delete(i); return {}; });
    shardCache.set(i, p);
  }
  return shardCache.get(i);
}

/** Moves played from a position: { san: [bands x (white, draw, black)] } or null. */
export async function node(epd) {
  const s = await shard(fnv1a32(epd) % meta.shards);
  return s[epd] || null;
}

/** Warm the cache for positions the user is likely to visit next. */
export function prefetch(epds) {
  for (const e of epds) shard(fnv1a32(e) % meta.shards);
}

/** Sum White/draw/Black counts over bands lo..hi (inclusive). */
export function tally(counts, lo, hi) {
  let w = 0, d = 0, b = 0;
  for (let i = lo; i <= hi; i++) {
    w += counts[i * 3]; d += counts[i * 3 + 1]; b += counts[i * 3 + 2];
  }
  return { w, d, b, n: w + d + b };
}

// ---------- masters tree (data/masters/, optional) ----------
// Over-the-board games from the Lichess broadcasts, both players 2200+.
// Same format as the club data; all games sit in the top band.
let mMeta;          // undefined: not loaded yet; null: not available
const mShards = new Map();

async function mastersMeta() {
  if (mMeta !== undefined) return mMeta;
  try {
    const r = await fetch(BASE + 'masters/meta.json');
    mMeta = r.ok ? await r.json() : null;
  } catch { mMeta = null; }
  return mMeta;
}
export const getMastersMeta = () => mMeta || null;

/** Moves masters played from a position: { san: counts } or null. */
export async function mastersNode(epd) {
  const m = await mastersMeta();
  if (!m) return null;
  const i = fnv1a32(epd) % m.shards;
  if (!mShards.has(i)) {
    mShards.set(i, fetch(`${BASE}masters/shards/${String(i).padStart(3, '0')}.json`)
      .then(r => (r.ok ? r.json() : {}))
      .catch(() => { mShards.delete(i); return {}; }));
  }
  return (await mShards.get(i))[epd] || null;
}
