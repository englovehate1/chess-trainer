// Stockfish 19 (lite, single-threaded WASM) in a Web Worker.
// Only loaded when the evaluation bar is switched on.

const PATH = 'vendor/stockfish/stockfish-19-lite-single.js';

let worker = null;
let ready = null;
let current = null; // { fen, white, onInfo }

function send(cmd) { worker.postMessage(cmd); }

function start() {
  if (ready) return ready;
  worker = new Worker(PATH);
  ready = new Promise(resolve => {
    worker.onmessage = e => {
      const line = typeof e.data === 'string' ? e.data : '';
      if (line === 'uciok') send('isready');
      else if (line === 'readyok') resolve();
      else if (line.startsWith('info') && current) parseInfo(line);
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
  // UCI scores are from the side to move; convert to White's point of view.
  const sign = current.white ? 1 : -1;
  let m = mate ? +mate[1] : null;
  if (m === 0) m = -1; // side to move is already mated
  current.onInfo({
    depth,
    cp: cp ? sign * +cp[1] : null,
    mate: m !== null ? sign * m : null,
    best: pv ? pv.split(' ')[0] : null,
    fen: current.fen,
  });
}

/** Analyse a position; onInfo is called as the search deepens. */
export async function analyse(fen, onInfo, depth = 18) {
  await start();
  send('stop');
  current = { fen, white: fen.split(' ')[1] === 'w', onInfo };
  send('position fen ' + fen);
  send('go depth ' + depth);
}

export function stop() {
  if (worker) send('stop');
  current = null;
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
