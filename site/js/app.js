// The board page: play any line, see what players at your rating play next,
// with notes whenever the line is inside one of the curated openings.
import { Chessground } from '../vendor/chessground/chessground.min.js';
import { Chess, SQUARES } from '../vendor/chess.js/chess.js';
import * as data from './data.js';
import * as engine from './engine.js';
import * as curated from './curated.js';
import { $, pct, esc, fmtCount, moveText, resultsBar, bandLabel, rating, mountRating, mountSearch, loadOpenings, footerCredit } from './common.js';

const MIN_GAMES = 30; // below this in the chosen range, widen the range

const state = {
  line: [],        // SAN moves of the current line (may run past the cursor)
  cursor: 0,       // number of moves played on the board
  orientation: 'white',
  hover: null,
  token: 0,
  evalOn: localStorage.getItem('ot.eval') === '1',
  trapOpen: false, // trap chip expanded
};

const epdOf = g => g.fen().split(' ').slice(0, 4).join(' ');
function gameAt(ply) {
  const g = new Chess();
  for (let i = 0; i < ply; i++) g.move(state.line[i]);
  return g;
}

// ---------- board ----------
const cg = Chessground($('board'), {
  coordinates: true,
  animation: { duration: 180 },
  highlight: { lastMove: true, check: true },
  movable: { free: false, showDests: true, events: { after: onBoardMove } },
  drawable: {
    enabled: false,
    brushes: {
      top: { key: 't', color: '#1f8a80', opacity: 0.85, lineWidth: 10 },
      alt: { key: 'a', color: '#1f8a80', opacity: 0.45, lineWidth: 10 },
      hover: { key: 'h', color: '#2c241c', opacity: 0.75, lineWidth: 12 },
    },
  },
});

function dests(g) {
  const d = new Map();
  for (const s of SQUARES) {
    const ms = g.moves({ square: s, verbose: true });
    if (ms.length) d.set(s, ms.map(m => m.to));
  }
  return d;
}

function onBoardMove(from, to) {
  const g = gameAt(state.cursor);
  let mv = null;
  try { mv = g.move({ from, to, promotion: 'q' }); } catch { }
  if (mv) play(mv.san); else render();
}
function play(san) {
  if (state.line[state.cursor] !== san) state.line = state.line.slice(0, state.cursor).concat(san);
  state.cursor++;
  render();
}
function go(ply) {
  state.cursor = Math.max(0, Math.min(state.line.length, ply));
  render();
}
function loadLine(moves, cursor) {
  state.line = moves ? moves.split(' ') : [];
  state.cursor = cursor ?? state.line.length;
  render();
  if (innerWidth <= 900) window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ---------- rendering ----------
let rows = [];

async function render() {
  const token = ++state.token;
  const g = gameAt(state.cursor);
  const turn = g.turn() === 'w' ? 'white' : 'black';
  const hist = g.history({ verbose: true });
  const last = hist[hist.length - 1];
  cg.set({
    fen: g.fen(), orientation: state.orientation, turnColor: turn,
    lastMove: last ? [last.from, last.to] : undefined, check: g.inCheck(),
    movable: { color: turn, dests: dests(g) },
  });
  renderHistory();
  updateUrl();
  renderEval(g);
  renderCaption();
  $('btn-start').disabled = $('btn-back').disabled = state.cursor === 0;
  $('btn-fwd').disabled = $('btn-end').disabled = state.cursor >= state.line.length;

  const [counts, masters] = await Promise.all([data.node(epdOf(g)), data.mastersNode(epdOf(g))]);
  state.masters = masters;
  // With no data here, check the previous position: if plenty of games played the
  // last move, the data stopped following them (a depth limit), not the players.
  const parent = !counts && state.cursor > 0 ? await data.node(epdOf(gameAt(state.cursor - 1))) : null;
  await data.namesReady();
  if (token !== state.token) return;
  renderOpeningName();
  renderMoves(g, counts, parent);
  renderBook(g, counts, masters, token);
  renderWiki(token);
  renderVariations(token);
}

// ---------- evaluation bar ----------
function renderEval(g) {
  const bar = $('evalbar'), line = $('engine-line');
  $('btn-eval').setAttribute('aria-pressed', String(state.evalOn));
  bar.hidden = line.hidden = !state.evalOn;
  bar.classList.toggle('flipped', state.orientation === 'black');
  if (!state.evalOn) { engine.stop(); return; }
  const fen = g.fen();
  line.textContent = 'Stockfish is thinking…';
  engine.analyse(fen, ev => {
    if (ev.fen !== gameAt(state.cursor).fen()) return; // stale
    const share = engine.whiteShare(ev);
    $('eb-fill').style.height = share + '%';
    $('eb-label').textContent = engine.label(ev);
    bar.classList.toggle('black-ahead', share < 50);
    let best = '';
    if (ev.best) {
      try {
        const mv = new Chess(fen).move({ from: ev.best.slice(0, 2), to: ev.best.slice(2, 4), promotion: ev.best[4] || 'q' });
        best = ` · best move <b>${esc(mv.san)}</b>`;
      } catch { }
    }
    const who = ev.mate !== null ? (ev.mate > 0 ? 'White mates' : 'Black mates') + ` in ${Math.abs(ev.mate)}`
      : Math.abs(ev.cp) < 50 ? 'roughly equal' : (ev.cp > 0 ? 'White' : 'Black') + ' is better';
    line.innerHTML = `<b>${engine.label(ev)}</b> (${who})${best} · Stockfish 19 lite, depth ${ev.depth}`;
  });
}

// ---------- curated notes: a caption under the board, details in a drawer ----------
let shownOp = null;   // the curated opening the caption is about
let trapHere = null;  // the trap flagged at this position
function lineEpds() {
  const g = new Chess(), out = [epdOf(g)];
  for (let i = 0; i < state.cursor; i++) { g.move(state.line[i]); out.push(epdOf(g)); }
  return out;
}
function renderCaption() {
  const cap = $('caption');
  const epds = lineEpds(), here = epds[epds.length - 1];
  const op = curated.active(epds);
  const note = curated.noteFor(here, op);
  shownOp = op || (note && note.opening) || null;
  if (!shownOp) { cap.hidden = true; closeAbout(); return; }
  cap.hidden = false;
  $('cap-note').hidden = !note;
  $('cap-note').textContent = note ? note.text : '';

  // Flag a trap when the position is on its line, past the opening's first moves
  // and within about four moves each of the end.
  const rootPly = Math.max(0, ...[...shownOp.rootEpds.values()].filter(p => p < epds.length && shownOp.rootEpds.get(epds[p]) === p));
  const prev = trapHere;
  trapHere = null;
  for (const t of shownOp.traps) {
    const i = t.epds.lastIndexOf(here);
    if (i >= 0 && i >= t.epds.length - 9 && i >= rootPly + 2) { trapHere = { t, end: i === t.epds.length - 1 }; break; }
  }
  if (!trapHere || !prev || prev.t !== trapHere.t) state.trapOpen = false;
  $('trap-chip').hidden = !trapHere;
  if (trapHere) {
    $('trap-chip').innerHTML = `<span aria-hidden="true">⚠</span> ${trapHere.end ? 'Trap' : 'Trap nearby'}: ${esc(trapHere.t.name)}`;
    $('trap-chip').setAttribute('aria-expanded', String(state.trapOpen));
  }
  $('cap-trap').hidden = !(trapHere && state.trapOpen);
  if (trapHere && state.trapOpen) {
    $('cap-trap').innerHTML = `${esc(trapHere.t.text)}${trapHere.end ? '' : ` <button class="link-btn" id="trap-show">Show me the trap</button>`}`;
  }
  $('about-btn').textContent = `About the ${shownOp.name} ›`;
  if (!$('about').hidden) renderAbout();
}

function renderAbout() {
  const op = shownOp;
  if (!op) return;
  $('about-title').textContent = op.name;
  $('about-side').textContent = op.side === 'white' ? 'An opening for White' : 'A defence for Black';
  const li = a => a.map(x => `<li>${esc(x)}</li>`).join('');
  $('about-body').innerHTML = `
    <h4>The idea</h4><p>${esc(op.concept)}</p>
    <h4>White's plans</h4><ul>${li(op.plans.white)}</ul>
    <h4>Black's plans</h4><ul>${li(op.plans.black)}</ul>
    <h4>After the opening</h4><p>${esc(op.aim)}</p>
    ${op.traps.length ? '<h4>Traps to know</h4>' + op.traps.map((t, i) => `
      <div class="trap-item"><strong>${esc(t.name)}</strong>
        <span class="moves-text">${esc(moveText(t.line))}</span>
        <p>${esc(t.text)}</p>
        <button class="link-btn" data-trap="${i}">Show it on the board</button></div>`).join('') : ''}`;
}
function openAbout() {
  renderAbout();
  $('about').hidden = $('scrim').hidden = false;
  document.body.classList.add('drawer-open');
  $('about-close').focus();
}
function closeAbout() {
  if ($('about').hidden) return;
  $('about').hidden = $('scrim').hidden = true;
  document.body.classList.remove('drawer-open');
}
function showTrap(op, t) {
  // Load the whole trap line, then sit where it leaves the opening's main moves,
  // so ▶ / → steps through it.
  const start = Math.max(0, ...op.roots.filter(r => (t.line + ' ').startsWith(r + ' ')).map(r => r.split(' ').length));
  closeAbout();
  loadLine(t.line, start);
}

$('about-btn').onclick = openAbout;
$('about-close').onclick = closeAbout;
$('scrim').onclick = closeAbout;
$('trap-chip').onclick = () => { state.trapOpen = !state.trapOpen; renderCaption(); };
$('caption').addEventListener('click', e => {
  if (e.target.id === 'trap-show' && trapHere) {
    // Step back to where the trap starts, keeping the rest of the line ahead.
    const t = trapHere.t, start = Math.max(0, ...shownOp.roots.filter(r => (t.line + ' ').startsWith(r + ' ')).map(r => r.split(' ').length));
    loadLine(t.line, Math.max(start, state.cursor));
  }
});
$('about-body').addEventListener('click', e => {
  const b = e.target.closest('[data-trap]');
  if (b && shownOp) showTrap(shownOp, shownOp.traps[+b.dataset.trap]);
});

// ---------- named variations that continue from this position ----------
async function renderVariations(token) {
  const card = $('vars');
  const here = state.line.slice(0, state.cursor);
  if (!here.length) { card.hidden = true; return; }
  const list = await loadOpenings();
  if (token !== state.token) return;
  const prefix = here.join(' ') + ' ';
  const family = ($('opening-name').textContent || '').split(':')[0];
  // Each name once: its most-played line.
  const byName = new Map();
  for (const o of list) {
    if (!(o.moves + ' ').startsWith(prefix) || o.moves.length + 1 <= prefix.length) continue;
    const cur = byName.get(o.name);
    if (!cur || o.games > cur.games) byName.set(o.name, o);
  }
  const vars = [...byName.values()].sort((a, b) => b.games - a.games);
  if (!vars.length) { card.hidden = true; return; }
  card.hidden = false;
  if (!card.dataset.init) { card.open = innerWidth > 900; card.dataset.init = '1'; }
  $('vars-sub').textContent = vars.length > 12 ? `top 12 of ${vars.length}` : `${vars.length}`;
  const n = here.length;
  const rest = o => o.moves.split(' ').slice(n).map((m, i) => {
    const ply = n + i;
    return ply % 2 === 0 ? `${ply / 2 + 1}.${m}` : (i === 0 ? `${Math.floor(ply / 2) + 1}…${m}` : m);
  }).join(' ');
  const label = o => (o.name.startsWith(family + ': ') ? o.name.slice(family.length + 2) : o.name);
  $('vars-list').innerHTML = vars.slice(0, 12).map((o, i) => `
    <li><button data-v="${i}"><span class="v-name">${esc(label(o))}</span>
      <span class="v-moves">${esc(rest(o))}</span><span class="v-games">${fmtCount(o.games)}</span></button></li>`).join('');
  card._vars = vars;
}
$('vars-list').addEventListener('click', e => {
  const b = e.target.closest('[data-v]');
  const o = b && $('vars')._vars[+b.dataset.v];
  if (o) loadLine(o.moves);
});

function renderOpeningName() {
  let found = null;
  for (let k = state.cursor; k >= 0 && !found; k--) found = data.nameOf(epdOf(gameAt(k)));
  $('eco').textContent = found ? found[0] : '—';
  $('opening-name').textContent = found ? found[1] : 'Starting position';
}

function renderHistory() {
  const el = $('history');
  if (!state.line.length) { el.innerHTML = '<li><span class="empty">Play a move on the board or pick one from the list.</span></li>'; return; }
  el.innerHTML = state.line.map((san, i) => {
    const num = i % 2 === 0 ? `<span class="num">${i / 2 + 1}.</span>` : '';
    const cls = i + 1 === state.cursor ? 'current' : i + 1 > state.cursor ? 'future' : '';
    return `<li>${num}<button class="${cls}" data-ply="${i + 1}">${esc(san)}</button></li>`;
  }).join('');
}

function rangeFor(counts) {
  // Widen the range one band at a time until there are enough games.
  let [lo, hi] = rating.range;
  const total = (l, h) => Object.values(counts).reduce((s, c) => s + data.tally(c, l, h).n, 0);
  const max = data.getMeta().bands.length - 1;
  while (total(lo, hi) < MIN_GAMES && (lo > 0 || hi < max)) {
    if (hi < max) hi++;
    if (total(lo, hi) >= MIN_GAMES) break;
    if (lo > 0) lo--;
  }
  return [lo, hi];
}

// "Italian Game: Two Knights Defense" -> "Two Knights Defense" when we're already in the Italian.
function shortName(nm, cur) {
  if (!nm || (cur && nm[1] === cur[1])) return '';
  const family = cur ? cur[1].split(':')[0] : null;
  return family && nm[1].startsWith(family + ': ') ? nm[1].slice(family.length + 2) : nm[1];
}

function renderMoves(g, counts, parent) {
  const list = $('moves'), notice = $('notice');
  notice.hidden = true;
  rows = [];
  if (!counts) {
    const maxBand = data.getMeta().bands.length - 1;
    const lastSan = state.line[state.cursor - 1];
    const reached = parent && parent[lastSan] ? data.tally(parent[lastSan], 0, maxBand).n : 0;
    list.innerHTML = reached >= data.getMeta().min_games
      ? `<li class="empty-state"><strong>The data stops here</strong>${reached.toLocaleString()} games reached this position, but the database doesn't follow games this deep in this line (to keep the data a manageable size), so there are no move statistics at club level from here.</li>`
      : `<li class="empty-state"><strong>Out of book</strong>Fewer than ${data.getMeta().min_games} games at any rating reached this position, so there's no club data from here.</li>`;
    $('summary').innerHTML = '';
    $('moves-sub').textContent = '';
    drawArrows();
    return;
  }
  const [lo, hi] = rangeFor(counts);
  const widened = lo !== rating.range[0] || hi !== rating.range[1];
  const curName = data.nameOf(epdOf(g));

  for (const [san, c] of Object.entries(counts)) {
    const t = data.tally(c, lo, hi);
    if (!t.n) continue;
    const child = new Chess(g.fen());
    const mv = child.move(san);
    const e = epdOf(child);
    rows.push({ san, t, from: mv.from, to: mv.to, name: shortName(data.nameOf(e), curName), epd: e, note: !!curated.noteFor(e) });
  }
  rows.sort((a, b) => b.t.n - a.t.n);
  const total = rows.reduce((s, r) => s + r.t.n, 0);

  // Moves players at this rating (almost) never choose, but stronger players do:
  // list them after the rest, with stats from the bands above.
  const maxBand = data.getMeta().bands.length - 1;
  const higher = [];
  if (hi < maxBand) {
    const up = Object.entries(counts).map(([san, c]) => ({ san, u: data.tally(c, hi + 1, maxBand) }));
    const upTotal = up.reduce((s, x) => s + x.u.n, 0);
    for (const { san, u } of up) {
      const own = rows.find(r => r.san === san);
      if ((own ? own.t.n : 0) >= 5 || u.n < 20 || u.n / upTotal < 0.02) continue;
      if (own) rows.splice(rows.indexOf(own), 1);
      const child = new Chess(g.fen());
      const mv = child.move(san);
      const e = epdOf(child);
      higher.push({ san, t: u, from: mv.from, to: mv.to, name: shortName(data.nameOf(e), curName), epd: e, note: !!curated.noteFor(e), higher: true });
    }
    higher.sort((a, b) => b.t.n - a.t.n).splice(5);
  }
  const upLabel = hi < maxBand ? bandLabel(hi + 1, maxBand) : '';

  // Badges: most played, and the best-scoring move for the side to move
  // among moves with a real sample (>= 3% of games and >= 50 games).
  const white = g.turn() === 'w';
  const score = t => ((white ? t.w : t.b) + t.d / 2) / t.n;
  let best = null;
  for (const r of rows) {
    if (r.t.n >= 50 && r.t.n / total >= 0.03 && (!best || score(r.t) > score(best.t))) best = r;
  }
  if (rows.length > 1) rows[0].pop = true;
  if (best && rows.length > 1) best.best = true;
  const sum = rows.reduce((a, r) => ({ w: a.w + r.t.w, d: a.d + r.t.d, b: a.b + r.t.b, n: a.n + r.t.n }), { w: 0, d: 0, b: 0, n: 0 });

  if (widened) {
    notice.hidden = false;
    notice.innerHTML = `Only a few games at ${bandLabel(...rating.range)} reach this position, so this shows <b>${bandLabel(lo, hi)}</b>.`;
  }
  $('summary').innerHTML = `
    <div class="summary-line"><span>Games from this position${widened ? ` (${bandLabel(lo, hi)})` : ''}</span><strong>${total.toLocaleString()}</strong></div>
    ${resultsBar(sum, true)}`;
  $('moves-sub').textContent = `${white ? 'White' : 'Black'} to move`;

  const tags = r => {
    const t = [];
    if (r.note) t.push('<span class="tag note" title="There is a note on this move">Note</span>');
    if (bookMoves().has(r.san)) t.push('<span class="tag book" title="Played regularly in master games (over the board, 2200+)">Book</span>');
    if (r.pop) t.push('<span class="tag pop" title="Played most often at this rating">Most played</span>');
    if (r.best) t.push(`<span class="tag best" title="Best score for ${white ? 'White' : 'Black'} at this rating (moves played in at least 3% of games)">Best results</span>`);
    return t.length ? `<span class="tags">${t.join('')}</span>` : '';
  };
  const own = rows.length;
  rows.push(...higher);
  list.innerHTML = rows.map((r, i) => r.higher ? `
    ${i === own ? `<li class="higher-head" aria-hidden="true">Played by stronger players (${upLabel})</li>` : ''}
    <li class="move higher" tabindex="0" data-i="${i}">
      <span class="who"><span class="san">${esc(r.san)}<span class="tags">${r.note ? '<span class="tag note">Note</span>' : ''}<span class="tag up" title="Rarely played at ${bandLabel(lo, hi)}; these numbers are from ${upLabel}">Higher ratings</span></span></span>${r.name ? `<span class="name" title="${esc(r.name)}">${esc(r.name)}</span>` : ''}</span>
      <span class="pl"><span class="played">—</span>
        <span class="share"></span>
        <span class="games">${fmtCount(r.t.n)} at ${upLabel}</span></span>
      ${resultsBar(r.t)}
      <span class="num" title="Games at ${upLabel}">${fmtCount(r.t.n)}*</span>
    </li>` : `
    <li class="move" tabindex="0" data-i="${i}">
      <span class="who"><span class="san">${esc(r.san)}${tags(r)}</span>${r.name ? `<span class="name" title="${esc(r.name)}">${esc(r.name)}</span>` : ''}</span>
      <span class="pl"><span class="played">${pct(r.t.n, total).toFixed(pct(r.t.n, total) < 10 ? 1 : 0)}%</span>
        <span class="share"><i style="width:${pct(r.t.n, rows[0].t.n)}%"></i></span>
        <span class="games">${fmtCount(r.t.n)} games</span></span>
      ${resultsBar(r.t)}
      <span class="num">${fmtCount(r.t.n)}</span>
    </li>`).join('');
  drawArrows();
  data.prefetch(rows.slice(0, 6).map(r => r.epd));
}

// ---------- master games, engine moves, Wikibooks ----------
const MASTER_MIN_SHARE = 0.05, MASTER_MIN_GAMES = 5;
function bookMoves() {
  const m = state.masters;
  if (!m) return new Set();
  const n = s => data.tally(m[s], 0, 6).n;
  const total = Object.keys(m).reduce((a, s) => a + n(s), 0);
  return new Set(Object.keys(m).filter(s => n(s) >= MASTER_MIN_GAMES && n(s) / total >= MASTER_MIN_SHARE));
}

function moveRow(r, total, i, extra = '') {
  return `
    <li class="move" tabindex="0" data-san="${esc(r.san)}">
      <span class="who"><span class="san">${esc(r.san)}${extra}</span>${r.name ? `<span class="name" title="${esc(r.name)}">${esc(r.name)}</span>` : ''}</span>
      <span class="pl"><span class="played">${pct(r.t.n, total).toFixed(pct(r.t.n, total) < 10 ? 1 : 0)}%</span>
        <span class="share"><i style="width:${pct(r.t.n, i)}%"></i></span>
        <span class="games">${fmtCount(r.t.n)} games</span></span>
      ${resultsBar(r.t)}
      <span class="num">${fmtCount(r.t.n)}</span>
    </li>`;
}

function renderBook(g, counts, masters, token) {
  const card = $('book'), list = $('book-list');
  card.classList.remove('engine');
  if (masters) {
    const curName = data.nameOf(epdOf(g));
    const club = counts ? new Set(Object.keys(counts)) : new Set();
    const mrows = Object.entries(masters).map(([san, c]) => {
      const child = new Chess(g.fen()); child.move(san);
      return { san, t: data.tally(c, 0, 6), name: shortName(data.nameOf(epdOf(child)), curName) };
    }).sort((a, b) => b.t.n - a.t.n).slice(0, 5);
    const total = Object.values(masters).reduce((a, c) => a + data.tally(c, 0, 6).n, 0);
    $('book-title').textContent = 'Master games';
    $('book-sub').textContent = `${total.toLocaleString()} games`;
    $('book-intro').innerHTML = counts
      ? 'Over-the-board games between players rated 2200+. Moves marked <span class="tag book">Book</span> above are the ones masters play.'
      : '<b>The theory continues here.</b> Too few club games reach this position, but masters have played it: these are their moves.';
    list.innerHTML = mrows.map(r => moveRow(r, total, mrows[0].t.n, !club.has(r.san) && counts ? '<span class="tags"><span class="tag up" title="Rare at club level">Masters only</span></span>' : '')).join('');
    card.hidden = false;
    return;
  }
  if (counts || g.isGameOver()) { card.hidden = true; return; }
  // Neither club games nor master games: ask Stockfish for its top moves.
  card.hidden = false;
  card.classList.add('engine');
  $('book-title').textContent = 'Engine suggestions';
  $('book-sub').textContent = 'Stockfish';
  $('book-intro').innerHTML = 'Neither club games nor master games go this far, so these are Stockfish\'s top moves. They are not book moves: the engine is often right, but human games may go elsewhere.';
  list.innerHTML = '<li class="empty-state">Stockfish is thinking…</li>';
  engine.top(g.fen(), 3, 14).then(lines => {
    if (token !== state.token || !lines) return;
    const white = g.turn() === 'w';
    list.innerHTML = lines.map(l => {
      const c = new Chess(g.fen());
      const sans = [];
      for (const u of l.pv.slice(0, 5)) {
        try { sans.push(c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san); } catch { break; }
      }
      const ev = l.mate !== null ? `Mate in ${Math.abs(l.mate)}` : `${l.cp > 0 ? '+' : ''}${(l.cp / 100).toFixed(1)}`;
      return `<li class="move engine-line" tabindex="0" data-san="${esc(sans[0] || '')}">
        <span class="who"><span class="san">${esc(sans[0] || '')}</span><span class="name">${esc(contText(sans, g.moveNumber(), white))}</span></span>
        <span class="ev">${ev}</span></li>`;
    }).join('');
    if (state.evalOn) renderEval(gameAt(state.cursor));
  });
}

// "12.Nf3 Nc6 13.Bb5" for a line starting at move number n.
function contText(sans, n, white) {
  return sans.map((m, i) => {
    const w = white ? i % 2 === 0 : i % 2 === 1;
    const num = n + Math.floor((i + (white ? 0 : 1)) / 2);
    return w ? `${num}.${m}` : (i === 0 ? `${num}…${m}` : m);
  }).join(' ');
}

// A Wikibooks "Chess Opening Theory" page for this exact move order, if one exists.
const wikiCache = new Map();
function wikiTitle(line) {
  return 'Chess_Opening_Theory/' + line.map((san, i) => (i % 2 === 0 ? `${i / 2 + 1}._${san}` : `${(i - 1) / 2 + 1}...${san}`)).join('/');
}
async function renderWiki(token) {
  const el = $('wiki');
  el.hidden = true;
  const line = state.line.slice(0, state.cursor);
  if (!line.length || line.length > 30) return;
  const title = wikiTitle(line);
  if (!wikiCache.has(title)) {
    wikiCache.set(title, fetch(`https://en.wikibooks.org/w/api.php?action=query&format=json&origin=*&titles=${encodeURIComponent(title)}`)
      .then(r => r.json()).then(j => !Object.keys(j.query.pages).includes('-1')).catch(() => false));
  }
  const ok = await wikiCache.get(title);
  if (!ok || token !== state.token) return;
  el.innerHTML = `<a href="https://en.wikibooks.org/wiki/${encodeURI(title)}" target="_blank" rel="noopener">Read about this position on Wikibooks ›</a>`;
  el.hidden = false;
}

function drawArrows() {
  const shapes = rows.filter(r => !r.higher).slice(0, 3).map((r, i) => ({ orig: r.from, dest: r.to, brush: i === 0 ? 'top' : 'alt' }));
  if (state.hover !== null && rows[state.hover]) {
    const r = rows[state.hover];
    shapes.push({ orig: r.from, dest: r.to, brush: 'hover' });
  }
  cg.setAutoShapes(shapes);
}

function updateUrl() {
  const h = state.line.slice(0, state.cursor).join(',');
  $('btn-practice').href = `practice.html?side=${state.orientation}` + (h ? '#' + h : '');
  history.replaceState(null, '', h ? '#' + h : location.pathname);
}

// ---------- events ----------
$('moves').addEventListener('click', e => {
  const li = e.target.closest('.move');
  if (li) { state.hover = null; play(rows[+li.dataset.i].san); }
});
$('moves').addEventListener('keydown', e => {
  const li = e.target.closest('.move');
  if (li && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); play(rows[+li.dataset.i].san); }
});
$('moves').addEventListener('mouseover', e => {
  const li = e.target.closest('.move');
  const i = li ? +li.dataset.i : null;
  if (i !== state.hover) { state.hover = i; drawArrows(); }
});
$('moves').addEventListener('mouseleave', () => { state.hover = null; drawArrows(); });
$('book-list').addEventListener('click', e => {
  const li = e.target.closest('li[data-san]');
  if (li && li.dataset.san) play(li.dataset.san);
});
$('book-list').addEventListener('keydown', e => {
  const li = e.target.closest('li[data-san]');
  if (li && li.dataset.san && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); play(li.dataset.san); }
});
$('history').addEventListener('click', e => {
  const b = e.target.closest('button[data-ply]');
  if (b) go(+b.dataset.ply);
});
$('btn-start').onclick = () => go(0);
$('btn-back').onclick = () => go(state.cursor - 1);
$('btn-fwd').onclick = () => go(state.cursor + 1);
$('btn-end').onclick = () => go(state.line.length);
$('btn-eval').onclick = () => {
  state.evalOn = !state.evalOn;
  localStorage.setItem('ot.eval', state.evalOn ? '1' : '0');
  renderEval(gameAt(state.cursor));
};
$('btn-flip').onclick = () => { state.orientation = state.orientation === 'white' ? 'black' : 'white'; render(); };
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('about').hidden) { closeAbout(); return; }
  if (e.target.closest('input, textarea') || !$('rating-pop').hidden) return;
  if (e.key === 'ArrowLeft') go(state.cursor - 1);
  else if (e.key === 'ArrowRight') go(state.cursor + 1);
  else if (e.key === 'Home') go(0);
  else if (e.key === 'End') go(state.line.length);
  else if (e.key === 'f') $('btn-flip').click();
  else if (e.key === 'e') $('btn-eval').click();
  else return;
  e.preventDefault();
});
mountSearch($('search'), $('search-results'), o => loadLine(o.moves));

// ---------- start ----------
function fromUrl() {
  const g = new Chess(), line = [];
  for (const san of decodeURIComponent(location.hash.slice(1)).split(',').filter(Boolean)) {
    try { g.move(san); line.push(san); } catch { break; }
  }
  return line;
}
(async () => {
  try {
    const [meta] = await Promise.all([data.init(), curated.load().catch(() => [])]);
    footerCredit(meta);
    mountRating(render);
    state.line = fromUrl();
    state.cursor = state.line.length;
    // Black openings start from Black's side of the board.
    const op = curated.active(lineEpds());
    if (op && op.side === 'black' && new URLSearchParams(location.search).get('side') !== 'white') state.orientation = 'black';
    cg.set({ animation: { enabled: false } }); // don't animate from the start position on load
    render();
    cg.set({ animation: { enabled: true } });
    addEventListener('hashchange', () => { state.line = fromUrl(); state.cursor = state.line.length; render(); });
  } catch (err) {
    $('moves').innerHTML = `<li class="empty-state"><strong>Data not available</strong>${esc(String(err.message || err))}</li>`;
  }
})();
