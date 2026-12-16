// Stockfish 19 (lite, single-threaded WASM) in a Web Worker.
// Only loaded when something needs it (the eval bar, or practice mode).
// One search runs at a time; starting a new one stops the old one.

const PATH = 'vendor/stockfish/stockfish-19-lite-single.js';

let worker = null;
let ready = null;
let job = null;      // { fen, white, onInfo, resolve, last }
let skip = 0;        // bestmove lines still owed by searches we stopped
let skill = 20;
let multi = 1;     // current MultiPV setting
function setMulti(n) { if (n !== multi) { send('setoption name MultiPV value ' + n); multi = n; } }

function send(cmd) { worker.postMessage(cmd); }

function start() {
  if (ready) return ready;
  worker = new Worker(PATH);
  ready = new Promise(resolve => {
    worker.onmessage = e => {
      const line = typeof e.data === 'string' ? e.data : '';
      if (line === 'uciok') send('isready');
      else if (line === 'readyok') resolve();
      else if (line.startsWith('bestmove')) onBest(line);
      else if (line.startsWith('info') && job && !skip) parseInfo(line);
    };
  });
  send('uci');
  return ready;
}

function parseInfo(line) {
  const depth = +(line.match(/ depth (\d+)/) || [])[1];
  const cp = line.match(/ score cp (-?\d+)/);
  const mate = line.match(/ score mate (-?\d+)/);
  const pv = (line.match(/ pv (.+)$/) || [])[1];
  if (!cp && !mate) return;
  const mpv = +(line.match(/ multipv (\d+)/) || [0, 1])[1];
  if (job.lines && pv) job.lines[mpv - 1] = { cp: cp ? (job.white ? 1 : -1) * +cp[1] : null, mate: mate ? (job.white ? 1 : -1) * +mate[1] : null, pv: pv.split(' '), depth };
  if (mpv !== 1) return;
  // UCI scores are from the side to move; convert to White's point of view.
  const sign = job.white ? 1 : -1;
  let m = mate ? +mate[1] : null;
  if (m === 0) m = -1; // side to move is already mated
  job.last = {
    depth,
    cp: cp ? sign * +cp[1] : null,
    mate: m !== null ? sign * m : null,
    best: pv ? pv.split(' ')[0] : null,
    fen: job.fen,
  };
  if (job.onInfo) job.onInfo(job.last);
}

function onBest(line) {
  if (skip) { skip--; return; }
  const j = job;
  job = null;
  if (!j) return;
  const move = line.split(' ')[1];
  if (j.lines) return j.resolve(j.lines.filter(Boolean));
  j.resolve({ ...(j.last || { cp: 0, mate: null, fen: j.fen }), best: move && move !== '(none)' ? move : null });
}

async function run(fen, go, onInfo, level = 20) {
  await start();
  if (job) { send('stop'); skip++; job.resolve(null); job = null; }
  if (level !== skill) { send(`setoption name Skill Level value ${level}`); skill = level; }
  setMulti(1);
  return new Promise(resolve => {
    job = { fen, white: fen.split(' ')[1] === 'w', onInfo, resolve, last: null };
    send('position fen ' + fen);
    send(go);
  });
}

/** Analyse a position; onInfo is called as the search deepens. Resolves with the final result. */
export function analyse(fen, onInfo, depth = 18) {
  return run(fen, 'go depth ' + depth, onInfo);
}

/** Final evaluation at a fixed depth (White's point of view), or null if interrupted. */
export function evaluate(fen, depth = 12) {
  return run(fen, 'go depth ' + depth);
}

/** A move for a practice opponent. level 0-20 is Stockfish's Skill Level. Resolves with a UCI move. */
export async function play(fen, level = 10, movetime = 400) {
  const r = await run(fen, 'go movetime ' + movetime, null, level);
  return r && r.best;
}

/** The top n moves (MultiPV) at a fixed depth: [{cp, mate, pv: [uci...]}] from White's view, or null if interrupted. */
export async function top(fen, n = 3, depth = 14) {
  await start();
  if (job) { send('stop'); skip++; job.resolve(null); job = null; }
  if (skill !== 20) { send('setoption name Skill Level value 20'); skill = 20; }
  setMulti(n);
  return new Promise(resolve => {
    job = { fen, white: fen.split(' ')[1] === 'w', onInfo: null, resolve, last: null, lines: [] };
    send('position fen ' + fen);
    send('go depth ' + depth);
  });
}

export function stop() {
  if (worker && job) { send('stop'); skip++; job.resolve(null); job = null; }
}

/** White's share of the bar (0-100) from an evaluation. */
export function whiteShare(ev) {
  if (ev.mate !== null) return ev.mate > 0 ? 100 : 0;
  const x = Math.max(-1500, Math.min(1500, ev.cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368 * x)) - 1);
}

export function label(ev) {
  if (ev.mate !== null) return (ev.mate > 0 ? '' : '-') + 'M' + Math.abs(ev.mate);
  const v = ev.cp / 100;
  return (v > 0 ? '+' : '') + v.toFixed(1);
}
