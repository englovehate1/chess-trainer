// Practice mode: you play one side, the other side plays like real players at
// your rating (moves picked in proportion to how often they're played). Every
// move you make is compared with what scores best at your rating. When the
// book runs out you can play on against Stockfish.
import { Chessground } from '../vendor/chessground/chessground.min.js';
import { Chess, SQUARES } from '../vendor/chess.js/chess.js';
import * as data from './data.js';
import * as engine from './engine.js';
import * as curated from './curated.js';
import { $, esc, fmtCount, moveText, bandLabel, rating, mountRating, footerCredit } from './common.js';

const MIN_GAMES = 20;                    // fewer games than this at the position = out of book
const BAND_SKILL = [1, 3, 5, 7, 9, 11, 14]; // rough Stockfish Skill Level for each rating band
const PREFS = 'ot.practice';
const epdOf = g => g.fen().split(' ').slice(0, 4).join(' ');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const prefs = Object.assign({ opening: 'italian', side: null, opp: 'real', notes: true },
  JSON.parse(localStorage.getItem(PREFS) || '{}'));
const savePrefs = () => localStorage.setItem(PREFS, JSON.stringify(prefs));

const state = {
  phase: 'setup',   // setup | book | after (book ran out) | engine | over
  line: [], startPly: 0, you: 'white', orientation: 'white',
  op: null,         // curated opening being practised (or null)
  log: [],          // { ply, san, who: 'you'|'opp', kind, text }
  busy: false, here: null, verdict: null, shownRange: null, hint: null, bookEndPly: null, token: 0,
};
let explorerLine = null; // a line passed in from Explore (#e4,e5,...)

// ---------- board ----------
const cg = Chessground($('board'), {
  coordinates: true,
  animation: { duration: 200 },
  highlight: { lastMove: true, check: true },
  movable: { free: false, showDests: true, events: { after: onUserMove } },
  drawable: { enabled: false, brushes: { hint: { key: 'h', color: '#1f8a80', opacity: 0.85, lineWidth: 10 } } },
});
function gameAt(n = state.line.length) {
  const g = new Chess();
  for (let i = 0; i < n; i++) g.move(state.line[i]);
  return g;
}
const mover = ply => (ply % 2 === 0 ? 'white' : 'black'); // who plays move number `ply` (0-based)
function dests(g) {
  const d = new Map();
  for (const s of SQUARES) {
    const ms = g.moves({ square: s, verbose: true });
    if (ms.length) d.set(s, ms.map(m => m.to));
  }
  return d;
}
function drawBoard() {
  const g = gameAt();
  const hist = g.history({ verbose: true });
  const last = hist[hist.length - 1];
  const turn = g.turn() === 'w' ? 'white' : 'black';
  const canMove = !state.busy && (state.phase !== 'book' || state.here) && turn === state.you && ['book', 'engine'].includes(state.phase) && !g.isGameOver();
  cg.set({
    fen: g.fen(), orientation: state.orientation, turnColor: turn,
    lastMove: last ? [last.from, last.to] : undefined, check: g.inCheck(),
    movable: { color: canMove ? state.you : undefined, dests: canMove ? dests(g) : new Map() },
  });
  cg.setAutoShapes(state.hint ? [{ orig: state.hint.from, dest: state.hint.to, brush: 'hint' }] : []);
  let found = null;
  for (let k = state.line.length; k >= 0 && !found; k--) found = data.nameOf(epdOf(gameAt(k)));
  $('eco').textContent = found ? found[0] : '—';
  $('opening-name').textContent = found ? found[1] : 'Starting position';
  $('btn-explore').href = 'board.html' + (state.line.length ? '#' + state.line.join(',') : '');
  $('btn-hint').disabled = !canMove;
  $('btn-undo').disabled = state.busy || !state.log.some(e => e.who === 'you');
}

// ---------- the book at a position ----------
function rangeFor(counts) {
  let [lo, hi] = rating.range;
  const total = (l, h) => Object.values(counts).reduce((s, c) => s + data.tally(c, l, h).n, 0);
  const max = data.getMeta().bands.length - 1;
  while (total(lo, hi) < 30 && (lo > 0 || hi < max)) {
    if (hi < max) hi++;
    if (total(lo, hi) >= 30) break;
    if (lo > 0) lo--;
  }
  return [lo, hi];
}
/** Moves played here at the user's rating, with the best-scoring one, or null if out of book. */
async function bookAt(g) {
  const counts = await data.node(epdOf(g));
  if (!counts) return null;
  const [lo, hi] = rangeFor(counts);
  const white = g.turn() === 'w';
  const rows = Object.entries(counts).map(([san, c]) => {
    const t = data.tally(c, lo, hi);
    return { san, t, score: t.n ? (100 * ((white ? t.w : t.b) + t.d / 2)) / t.n : 0 };
  }).filter(r => r.t.n).sort((a, b) => b.t.n - a.t.n);
  const total = rows.reduce((s, r) => s + r.t.n, 0);
  if (total < MIN_GAMES) return null;
  rows.forEach(r => { r.share = r.t.n / total; });
  let best = null;
  for (const r of rows) if (r.t.n >= 50 && r.share >= 0.03 && (!best || r.score > best.score)) best = r;
  return { rows, total, main: rows[0], best: best || rows[0], widened: lo !== rating.range[0] || hi !== rating.range[1], lo, hi };
}

// ---------- coach ----------
const KIND = {
  good: ['Good', 'c-good'], ok: ['Playable', 'c-ok'], weak: ['Weaker', 'c-weak'], mistake: ['Mistake', 'c-weak'],
  info: ['', 'c-info'], opp: ['', 'c-opp'], end: ['Book over', 'c-info'],
};
const msg = (kind, html) => { const [label, cls] = KIND[kind]; return `<p class="c-msg ${cls}">${label ? `<b>${label}.</b> ` : ''}${html}</p>`; };
/** Show a message. The verdict on your last move stays on top until your next move. */
function coach(kind, html, extra = '') {
  const ep = curated.noteFor(epdOf(gameAt()), state.op);
  const note = prefs.notes && ep ? `<p class="c-note"><b>Note:</b> ${esc(ep.text)}</p>` : '';
  const v = state.verdict;
  $('coach').innerHTML = (v ? msg(v.kind, v.html) + v.extra : '') + msg(kind, html) + extra + note;
}
function verdict(kind, html, extra = '') {
  state.verdict = { kind, html, extra };
  const ep = curated.noteFor(epdOf(gameAt()), state.op);
  $('coach').innerHTML = msg(kind, html) + extra + (prefs.notes && ep ? `<p class="c-note"><b>Note:</b> ${esc(ep.text)}</p>` : '');
}
const sideName = c => (c === 'white' ? 'White' : 'Black');
const pc = x => Math.round(x) + '%';
const num = ply => (ply % 2 === 0 ? `${ply / 2 + 1}.` : `${Math.floor(ply / 2) + 1}…`);

function renderLog() {
  const tags = { good: 'Good', ok: 'Playable', weak: 'Weaker', mistake: 'Mistake', book: 'Book', off: 'Sideline' };
  $('log').innerHTML = state.log.map(e => e.who === 'sys' ? `<li class="sys">${e.text}</li>` : `
    <li class="${e.who}"><span class="l-move">${num(e.ply)}${esc(e.san)}</span>
      ${e.kind && tags[e.kind] ? `<span class="l-tag t-${e.kind}">${tags[e.kind]}</span>` : ''}
      ${e.text ? `<span class="l-text">${e.text}</span>` : ''}</li>`).join('');
  const mine = state.log.filter(e => e.who === 'you');
  const n = k => mine.filter(e => e.kind === k).length;
  $('score').textContent = mine.length ? `${n('good')} good · ${n('ok')} playable · ${n('weak') + n('mistake')} weaker` : '';
  $('log').scrollTop = $('log').scrollHeight; // scroll the list only, never the page
}

// When too few games at the chosen rating reach a position, bookAt() borrows
// neighbouring bands. Say so in the log whenever the range in use changes.
const ownLabel = () => bandLabel(...rating.range);
function rangeNote(book) {
  const label = bandLabel(book.lo, book.hi);
  if (label === (state.shownRange || ownLabel())) return '';
  state.shownRange = label;
  const text = book.widened
    ? `From here: games at <b>${label}</b>. Too few games at ${ownLabel()} reach this position.`
    : `Back to games at your rating (<b>${label}</b>).`;
  state.log.push({ ply: state.line.length, who: 'sys', text, label });
  renderLog();
  return text;
}
const atRating = book => (book.widened ? `at ${bandLabel(book.lo, book.hi)}` : 'at your rating');

// ---------- flow ----------
async function nextTurn() {
  const token = state.token;
  state.here = null;
  drawBoard();
  const g = gameAt();
  if (g.isGameOver()) return gameOver(g);
  const yourTurn = mover(state.line.length) === state.you;
  if (state.phase === 'book') {
    const book = await bookAt(g);
    if (token !== state.token) return;
    if (!book) return bookEnd();
    const note = rangeNote(book);
    if (yourTurn) {
      state.here = book; drawBoard();
      if (note) $('coach').insertAdjacentHTML('beforeend', `<p class="c-range">${note}</p>`);
      return;
    }
    return opponentBook(book, token, note);
  }
  if (state.phase === 'engine' && !yourTurn) return opponentEngine(token);
}

async function opponentBook(book, token, note = '') {
  state.busy = true; drawBoard();
  const pool = prefs.opp === 'main' ? book.rows.filter(r => r.share >= 0.10) : book.rows;
  const list = pool.length ? pool : [book.main];
  let x = Math.random() * list.reduce((s, r) => s + r.t.n, 0), pick = list[0];
  for (const r of list) { x -= r.t.n; if (x <= 0) { pick = r; break; } }
  await sleep(550);
  if (token !== state.token) return;
  const ply = state.line.length;
  state.line.push(pick.san);
  state.busy = false;
  const sideline = pick !== book.main && pick.share < 0.25;
  state.log.push({ ply, san: pick.san, who: 'opp', kind: sideline ? 'off' : 'book',
    text: sideline ? `Played in ${pc(100 * pick.share)} of games (main move: ${esc(book.main.san)})` : '' });
  renderLog();
  coach(sideline ? 'opp' : 'info', sideline
    ? `Your opponent left the main line with <b>${num(ply)}${esc(pick.san)}</b>, a move played in ${pc(100 * pick.share)} of games here. Find the best reply.`
    : `${sideName(mover(ply))} played <b>${num(ply)}${esc(pick.san)}</b>. Your move.`,
    note ? `<p class="c-range">${note}</p>` : '');
  nextTurn();
}

async function onUserMove(from, to) {
  const before = gameAt();
  let mv = null;
  try { mv = before.move({ from, to, promotion: 'q' }); } catch { }
  if (!mv) return drawBoard();
  const ply = state.line.length;
  const fenBefore = gameAt().fen();
  state.line.push(mv.san);
  state.hint = null;
  state.verdict = null;
  const entry = { ply, san: mv.san, who: 'you' };

  if (state.phase === 'engine') {
    state.log.push(entry); renderLog();
    coach('info', `You played <b>${num(ply)}${esc(mv.san)}</b>.`);
    return nextTurn();
  }

  const book = state.here;
  const row = book && book.rows.find(r => r.san === mv.san);
  if (row && row.t.n >= 10) {
    const best = book.best, diff = best.score - row.score;
    const rare = row.t.n < 50 ? ` Only ${fmtCount(row.t.n)} games, so treat this as a rough guide.` : '';
    let kind, text;
    if (row === best || diff <= 2) {
      kind = 'good';
      text = row === best ? `<b>${esc(mv.san)}</b> scores best here ${atRating(book)} (${pc(row.score)} for ${sideName(state.you)}).`
        : `<b>${esc(mv.san)}</b> scores about as well as the best move (${pc(row.score)}; ${esc(best.san)} ${pc(best.score)}).`;
      if (row === book.main && row !== best) text += ' It is also the most played move.';
    } else if (diff <= 6) {
      kind = 'ok';
      text = `<b>${esc(mv.san)}</b> scores ${pc(row.score)} for ${sideName(state.you)}; <b>${esc(best.san)}</b> scores ${pc(best.score)} ${atRating(book)}.`;
    } else {
      kind = 'weak';
      text = `<b>${esc(mv.san)}</b> scores only ${pc(row.score)} here; <b>${esc(best.san)}</b> scores ${pc(best.score)}.`;
    }
    entry.kind = kind; entry.text = text + rare;
    state.log.push(entry); renderLog();
    verdict(kind, text + rare, kind === 'weak' ? '<p><button class="link-btn" data-act="undo">Take it back and try again</button></p>' : '');
    return nextTurn();
  }

  // A move (almost) nobody plays at this rating: ask Stockfish how much it costs.
  state.busy = true; drawBoard();
  coach('info', `<b>${esc(mv.san)}</b> leaves the book. Checking it with Stockfish…`);
  const token = state.token;
  const e1 = await engine.evaluate(fenBefore, 12);
  const e2 = e1 && await engine.evaluate(gameAt().fen(), 12);
  if (token !== state.token) return;
  state.busy = false;
  const val = e => (e.mate !== null ? Math.sign(e.mate) * 10000 : e.cp);
  const sign = state.you === 'white' ? 1 : -1;
  const loss = e1 && e2 ? (val(e1) - val(e2)) * sign : 0;
  let bestSan = '';
  try { if (e1 && e1.best) bestSan = new Chess(fenBefore).move({ from: e1.best.slice(0, 2), to: e1.best.slice(2, 4), promotion: e1.best[4] || 'q' }).san; } catch { }
  const bookBest = book ? ` The best-scoring book move was <b>${esc(book.best.san)}</b>.` : '';
  let kind, text;
  if (loss <= 50) { kind = 'ok'; text = `<b>${esc(mv.san)}</b> is rarely played, but Stockfish rates it about as good as its own choice${bestSan ? ` (${esc(bestSan)})` : ''}.${bookBest}`; }
  else if (loss <= 150) { kind = 'weak'; text = `<b>${esc(mv.san)}</b> is rarely played and gives away about ${(loss / 100).toFixed(1)} pawns. Stockfish prefers <b>${esc(bestSan)}</b>.${bookBest}`; }
  else { kind = 'mistake'; text = `<b>${esc(mv.san)}</b> costs about ${loss >= 5000 ? 'the game' : (loss / 100).toFixed(1) + ' pawns'}. Stockfish's move was <b>${esc(bestSan)}</b>.${bookBest}`; }
  entry.kind = kind; entry.text = text;
  state.log.push(entry); renderLog();
  verdict(kind, text, kind !== 'ok' ? '<p><button class="link-btn" data-act="undo">Take it back and try again</button></p>' : '');
  nextTurn();
}

function bookEnd() {
  state.phase = 'after';
  state.bookEndPly = state.line.length;
  drawBoard();
  const mine = state.log.filter(e => e.who === 'you');
  const n = k => mine.filter(e => e.kind === k).length;
  const skill = BAND_SKILL[Math.round((rating.range[0] + rating.range[1]) / 2)];
  const aim = state.op ? `<p class="c-aim"><b>What to aim for now:</b> ${esc(state.op.aim)}</p>` : '';
  $('end').hidden = false;
  $('end').innerHTML = `
    <p><b>Out of book after ${Math.ceil(state.line.length / 2)} moves.</b> Too few games at your rating reach this position to say what's best.</p>
    <p>You played ${mine.length} move${mine.length === 1 ? "" : "s"}: ${n('good')} good, ${n('ok')} playable, ${n('weak') + n('mistake')} weaker.</p>
    ${aim}
    <button class="btn-primary" data-act="playon">Play on against Stockfish</button>
    <p class="hint small">Stockfish plays at a reduced strength (skill ${skill} of 20), roughly matched to ${bandLabel(...rating.range)}.</p>`;
  coach('end', `No more data from here. ${state.op ? 'See what to aim for below, or play' : 'Play'} on against Stockfish.`);
}

function playOn() {
  state.phase = 'engine';
  $('end').hidden = true;
  coach('info', 'Playing on against Stockfish. No feedback from here; use Open in Explore afterwards to check the game with the engine.');
  nextTurn();
}

async function opponentEngine(token) {
  state.busy = true; drawBoard();
  const skill = BAND_SKILL[Math.round((rating.range[0] + rating.range[1]) / 2)];
  const fen = gameAt().fen();
  const [uci] = await Promise.all([engine.play(fen, skill, 500), sleep(400)]);
  if (token !== state.token || !uci) return;
  const g = gameAt();
  const mv = g.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || 'q' });
  const ply = state.line.length;
  state.line.push(mv.san);
  state.busy = false;
  state.log.push({ ply, san: mv.san, who: 'opp' });
  renderLog();
  coach('info', `Stockfish played <b>${num(ply)}${esc(mv.san)}</b>. Your move.`);
  nextTurn();
}

function gameOver(g) {
  state.phase = 'over';
  drawBoard();
  const res = g.isCheckmate() ? `Checkmate: ${sideName(g.turn() === 'w' ? 'black' : 'white')} wins.` : 'Draw.';
  coach('info', `<b>${res}</b> Use Open in Explore to look through the game.`);
}

function takeBack() {
  if (state.busy) return;
  let i = state.line.length - 1;
  while (i >= 0 && mover(i) !== state.you) i--;
  if (i < state.startPly) return;
  state.token++;
  engine.stop();
  state.line = state.line.slice(0, i);
  state.log = state.log.filter(e => e.ply < i);
  state.shownRange = [...state.log].reverse().find(e => e.who === 'sys')?.label || null;
  state.hint = null;
  state.verdict = null;
  if (state.bookEndPly !== null && i < state.bookEndPly) { state.phase = 'book'; state.bookEndPly = null; $('end').hidden = true; }
  if (state.phase === 'over') state.phase = 'engine';
  renderLog();
  coach('info', 'Taken back. Your move.');
  nextTurn();
}

async function hint() {
  const g = gameAt();
  if (state.phase === 'book' && state.here) {
    const b = state.here;
    const mv = new Chess(g.fen()).move(b.best.san);
    state.hint = { from: mv.from, to: mv.to };
    drawBoard();
    coach('info', `Best results ${atRating(b)}: <b>${esc(b.best.san)}</b> (${pc(b.best.score)} for ${sideName(state.you)}).` +
      (b.main !== b.best ? ` Most played: <b>${esc(b.main.san)}</b> (${pc(100 * b.main.share)} of games).` : ' It is also the most played move.'));
  } else if (state.phase === 'engine') {
    coach('info', 'Asking Stockfish…');
    const e = await engine.evaluate(g.fen(), 14);
    if (!e || !e.best) return;
    state.hint = { from: e.best.slice(0, 2), to: e.best.slice(2, 4) };
    drawBoard();
    coach('info', 'Stockfish suggests the arrowed move.');
  }
}

// ---------- setup ----------
function startLine() {
  if (prefs.opening === 'here' && explorerLine) return explorerLine;
  const op = curated.all().find(o => o.id === prefs.opening) || curated.all()[0];
  return (op.start || op.roots[0]).split(' ');
}
function defaultSide() {
  if (prefs.opening === 'here') return mover(explorerLine.length) === 'white' ? 'white' : 'black';
  const op = curated.all().find(o => o.id === prefs.opening);
  return op ? op.side : 'white';
}
function renderSetup() {
  const ops = curated.all();
  const group = (label, test) => `<optgroup label="${label}">${ops.filter(test).map(o =>
    `<option value="${o.id}"${o.id === prefs.opening ? ' selected' : ''}>${esc(o.name)}</option>`).join('')}</optgroup>`;
  const start = o => o.start || o.roots[0];
  $('opt-opening').innerHTML =
    (explorerLine ? `<option value="here"${prefs.opening === 'here' ? ' selected' : ''}>Position from Explore (${esc(moveText(explorerLine.join(' ')).slice(0, 40))}${explorerLine.length > 8 ? '…' : ''})</option>` : '') +
    group('For White', o => o.side === 'white') +
    group('For Black against 1.e4', o => o.side === 'black' && start(o).startsWith('e4')) +
    group('For Black against 1.d4', o => o.side === 'black' && start(o).startsWith('d4'));
  const side = prefs.side || defaultSide();
  $('opt-side').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === side)));
  $('opt-opp').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === prefs.opp)));
  $('opt-notes').checked = prefs.notes;
  // Show the starting position behind the setup card.
  state.line = startLine(); state.orientation = side; state.phase = 'setup'; state.verdict = null;
  drawBoard();
  coach('info', 'Pick an opening and a side, then press <b>Start practice</b>.');
}
$('opt-opening').onchange = e => { prefs.opening = e.target.value; prefs.side = null; savePrefs(); renderSetup(); };
$('opt-side').onclick = e => { const b = e.target.closest('button'); if (b) { prefs.side = b.dataset.v; savePrefs(); renderSetup(); } };
$('opt-opp').onclick = e => { const b = e.target.closest('button'); if (b) { prefs.opp = b.dataset.v; savePrefs(); renderSetup(); } };
$('opt-notes').onchange = e => { prefs.notes = e.target.checked; savePrefs(); };

function start() {
  state.token++;
  engine.stop();
  state.you = prefs.side || defaultSide();
  state.orientation = state.you;
  state.op = prefs.opening === 'here' ? null : curated.all().find(o => o.id === prefs.opening);
  state.line = startLine().slice();
  state.startPly = state.line.length;
  state.log = []; state.hint = null; state.verdict = null; state.shownRange = null; state.bookEndPly = null; state.busy = false;
  state.phase = 'book';
  if (!state.op) state.op = curated.active([...Array(state.line.length + 1).keys()].map(k => epdOf(gameAt(k))));
  $('setup').hidden = true;
  $('log-card').hidden = false;
  $('end').hidden = true;
  renderLog();
  coach('info', mover(state.line.length) === state.you ? 'Your move.' : 'Your opponent is thinking…');
  nextTurn();
  if (innerWidth <= 900) window.scrollTo({ top: 0, behavior: 'smooth' });
}
$('btn-start').onclick = start;
$('btn-restart').onclick = start;
$('btn-setup').onclick = () => {
  state.token++; engine.stop(); state.busy = false;
  $('setup').hidden = false; $('log-card').hidden = true;
  renderSetup();
};
$('btn-hint').onclick = hint;
$('btn-undo').onclick = takeBack;
$('btn-flip').onclick = () => { state.orientation = state.orientation === 'white' ? 'black' : 'white'; drawBoard(); };
document.addEventListener('click', e => {
  const a = e.target.closest('[data-act]');
  if (!a) return;
  if (a.dataset.act === 'undo') takeBack();
  if (a.dataset.act === 'playon') playOn();
});
document.addEventListener('keydown', e => {
  if (e.target.closest('input, select, textarea') || !$('rating-pop').hidden) return;
  if (e.key === 'h') hint();
  else if (e.key === 'ArrowLeft') takeBack();
  else if (e.key === 'f') $('btn-flip').click();
  else return;
  e.preventDefault();
});

// ---------- start ----------
(async () => {
  try {
    const [meta] = await Promise.all([data.init(), curated.load()]);
    footerCredit(meta);
    mountRating(() => {});
    // A line from Explore: practise from that position.
    const g = new Chess(), line = [];
    for (const san of decodeURIComponent(location.hash.slice(1)).split(',').filter(Boolean)) {
      try { g.move(san); line.push(san); } catch { break; }
    }
    if (line.length) {
      explorerLine = line;
      prefs.opening = 'here';
      prefs.side = new URLSearchParams(location.search).get('side') || null;
    } else if (prefs.opening === 'here') prefs.opening = 'italian';
    const id = new URLSearchParams(location.search).get('o');
    if (id && curated.all().some(o => o.id === id)) { prefs.opening = id; prefs.side = null; }
    renderSetup();
  } catch (err) {
    $('coach').innerHTML = `<p class="c-msg c-weak"><b>Data not available.</b> ${esc(String(err.message || err))}</p>`;
  }
})();
