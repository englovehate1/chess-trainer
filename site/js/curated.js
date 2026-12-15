// Curated opening notes (site/curated/*.json), checked against the game data
// by pipeline/check_curated.py. Notes are matched by position (EPD), so they
// also show up when a line is reached by a different move order.
import { Chess } from '../vendor/chess.js/chess.js';

const epdOf = g => g.fen().split(' ').slice(0, 4).join(' ');
let openings = [];          // [{...json, rootEpds: Map<epd, ply>}]
const notesByEpd = new Map(); // epd -> [{opening, text}]

function epdAfter(line) {
  const g = new Chess();
  for (const san of line.split(' ')) g.move(san);
  return { epd: epdOf(g), ply: line.split(' ').length };
}

export async function load() {
  const r = await fetch('curated/index.json');
  if (!r.ok) return [];
  const ids = await r.json();
  const files = await Promise.all(ids.map(id => fetch(`curated/${id}.json`).then(x => (x.ok ? x.json() : null)).catch(() => null)));
  openings = files.filter(Boolean).map(op => {
    const rootEpds = new Map();
    for (const root of op.roots) { const { epd, ply } = epdAfter(root); rootEpds.set(epd, ply); }
    for (const n of op.notes) {
      const { epd } = epdAfter(n.line);
      if (!notesByEpd.has(epd)) notesByEpd.set(epd, []);
      notesByEpd.get(epd).push({ opening: op, text: n.text });
    }
    // Every position along each trap line, so a trap can be flagged as you approach it.
    const traps = (op.traps || []).map(t => {
      const g = new Chess(), epds = [epdOf(g)];
      for (const san of t.line.split(' ')) { g.move(san); epds.push(epdOf(g)); }
      return { ...t, epds };
    });
    return { ...op, traps, rootEpds };
  });
  return openings;
}

export const all = () => openings;

/** The curated opening for a line: the deepest root reached along it. */
export function active(epds) {
  let best = null, bestPly = -1;
  for (const op of openings) {
    for (const e of epds) {
      const ply = op.rootEpds.get(e);
      if (ply !== undefined && ply > bestPly) { best = op; bestPly = ply; }
    }
  }
  return best;
}

/** Note for the current position, preferring the active opening's own note. */
export function noteFor(epd, op) {
  const list = notesByEpd.get(epd);
  if (!list) return null;
  return (op && list.find(n => n.opening.id === op.id)) || list[0];
}
