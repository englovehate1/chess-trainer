import { Chessground } from '../vendor/chessground/chessground.min.js';
import { Chess, SQUARES } from '../vendor/chess.js/chess.js';
import * as data from './data.js';

const MIN_GAMES = 30;          // below this in the chosen range, widen the range
const STORE = 'ot.range';
const $ = id => document.getElementById(id);
let firstVisit = false; // set by loadRange() when no rating has been saved yet

const state = {
  line: [],        // SAN moves of the current line (may run past the cursor)
  cursor: 0,       // number of moves played on the board
  range: loadRange(),
  pick: null,      // first band tapped when making a range
  orientation: 'white',
  hover: null,
  token: 0,
};

function loadRange() {
  try {
    const r = JSON.parse(localStorage.getItem(STORE));
    if (Array.isArray(r) && r.length === 2) return r;
  } catch { }
  firstVisit = true;
  return [2, 4]; // 1200-1800 until the user picks
}

// ---------- helpers ----------
const epdOf = g => g.fen().split(' ').slice(0, 4).join(' ');
const pct = (x, n) => (n ? (100 * x) / n : 0);
function fmtCount(n) {
  if (n < 1000) return String(n);
  if (n < 1e6) return (n / 1e3).toFixed(n < 1e4 ? 1 : 0).replace(/\.0$/, '') + 'k';
  return (n / 1e6).toFixed(n < 1e7 ? 2 : 1).replace(/\.?0+$/, '') + 'M';
}
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function gameAt(ply) {
  const g = new Chess();
  for (let i = 0; i < ply; i++) g.move(state.line[i]);
  return g;
}
function bandLabel(lo, hi) {
  const b = data.getMeta().bands;
  if (lo === hi) return b[lo];
  const from = b[lo].startsWith('<') ? '<' + b[lo].slice(1) : b[lo].split('-')[0];
  const to = b[hi].endsWith('+') ? b[hi] : b[hi].split('-')[1];
  return lo === 0 ? `up to ${to}` : `${from}–${to}`;
}

function resultsBar(t, big = false) {
  const w = pct(t.w, t.n), d = pct(t.d, t.n), b = pct(t.b, t.n);
  const lab = (v, min) => (v >= min ? Math.round(v) + '%' : '');
  const title = `White wins ${Math.round(w)}% · Draws ${Math.round(d)}% · Black wins ${Math.round(b)}%`;
  return `<div class="res${big ? ' big' : ''}" title="${title}" aria-label="${title}">
    <span class="w" style="width:${w}%">${lab(w, 11)}</span><span class="d" style="width:${d}%">${lab(d, big ? 12 : 16)}</span><span class="b" style="width:${b}%">${lab(b, 11)}</span></div>`;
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
      top: { key: 't', color: '#b4532a', opacity: 0.85, lineWidth: 10 },
      alt: { key: 'a', color: '#b4532a', opacity: 0.45, lineWidth: 10 },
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
  renderBands();
  updateUrl();
  $('btn-start').disabled = $('btn-back').disabled = state.cursor === 0;
  $('btn-fwd').disabled = $('btn-end').disabled = state.cursor >= state.line.length;

  const epd = epdOf(g);
  const counts = await data.node(epd);
  await data.namesReady();
  if (token !== state.token) return;
  renderOpeningName();
  renderMoves(g, counts);
}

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

function renderBands() {
  const [lo, hi] = state.range;
  $('bands').innerHTML = data.getMeta().bands.map((b, i) =>
    `<button class="band${i >= lo && i <= hi ? ' on' : ''}" data-band="${i}" aria-pressed="${i >= lo && i <= hi}">${b.replace('-', '–')}</button>`).join('');
  $('band-hint').textContent = state.pick !== null
    ? 'Now tap a second band to make a range, or tap the same one again for just that band.'
    : `Showing ${bandLabel(lo, hi)}. Tap your band, then a second one to make a range (a range gives more games per position).`;
  $('rating-value').textContent = bandLabel(lo, hi);
}

// ---------- rating popover ----------
function openRating(open) {
  $('rating-pop').hidden = !open;
  $('rating-pill').setAttribute('aria-expanded', String(open));
  if (!open) {
    state.pick = null;
    $('pop-welcome').hidden = true;
    localStorage.setItem(STORE, JSON.stringify(state.range));
    renderBands();
  }
}
$('rating-pill').addEventListener('click', e => { e.stopPropagation(); openRating($('rating-pop').hidden); });
$('pop-done').addEventListener('click', () => openRating(false));
document.addEventListener('click', e => {
  if (!$('rating-pop').hidden && !e.target.closest('.rating-menu')) openRating(false);
});

function rangeFor(counts) {
  // Widen the range one band at a time until there are enough games.
  let [lo, hi] = state.range;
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

function renderMoves(g, counts) {
  const list = $('moves'), notice = $('notice');
  notice.hidden = true;
  rows = [];
  if (!counts) {
    list.innerHTML = `<li class="empty-state"><strong>Out of book</strong>Fewer than ${data.getMeta().min_games} games reached this position in the database, so there's no data from here.</li>`;
    $('summary').innerHTML = '';
    $('moves-sub').textContent = '';
    drawArrows();
    return;
  }
  const [lo, hi] = rangeFor(counts);
  const widened = lo !== state.range[0] || hi !== state.range[1];
  const here = epdOf(g);
  const curName = data.nameOf(here);

  for (const [san, c] of Object.entries(counts)) {
    const t = data.tally(c, lo, hi);
    if (!t.n) continue;
    const child = new Chess(g.fen());
    const mv = child.move(san);
    const nm = data.nameOf(epdOf(child));
    rows.push({ san, t, from: mv.from, to: mv.to, name: shortName(nm, curName), epd: epdOf(child) });
  }
  rows.sort((a, b) => b.t.n - a.t.n);
  const total = rows.reduce((s, r) => s + r.t.n, 0);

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
    notice.innerHTML = `Only a few games at ${bandLabel(...state.range)} reach this position, so this shows <b>${bandLabel(lo, hi)}</b>.`;
  }
  $('summary').innerHTML = `
    <div class="summary-line"><span>Games from this position${widened ? ` (${bandLabel(lo, hi)})` : ''}</span><strong>${total.toLocaleString()}</strong></div>
    ${resultsBar(sum, true)}`;
  $('moves-sub').textContent = `${g.turn() === 'w' ? 'White' : 'Black'} to move`;

  list.innerHTML = rows.map((r, i) => `
    <li class="move" tabindex="0" data-i="${i}">
      <span class="who"><span class="san">${esc(r.san)}${r.pop || r.best ? `<span class="tags">${r.pop ? '<span class="tag pop" title="Played most often at this rating">Most played</span>' : ''}${r.best ? `<span class="tag best" title="Best score for ${white ? 'White' : 'Black'} at this rating (moves played in at least 3% of games)">Best results</span>` : ''}</span>` : ''}</span>${r.name ? `<span class="name" title="${esc(r.name)}">${esc(r.name)}</span>` : ''}</span>
      <span class="pl"><span class="played">${pct(r.t.n, total).toFixed(pct(r.t.n, total) < 10 ? 1 : 0)}%</span>
        <span class="share"><i style="width:${pct(r.t.n, rows[0].t.n)}%"></i></span>
        <span class="games">${fmtCount(r.t.n)} games</span></span>
      ${resultsBar(r.t)}
      <span class="num">${fmtCount(r.t.n)}</span>
    </li>`).join('');
  drawArrows();
  data.prefetch(rows.slice(0, 6).map(r => r.epd));
}

function drawArrows() {
  const shapes = rows.slice(0, 3).map((r, i) => ({ orig: r.from, dest: r.to, brush: i === 0 ? 'top' : 'alt' }));
  if (state.hover !== null && rows[state.hover]) {
    const r = rows[state.hover];
    shapes.push({ orig: r.from, dest: r.to, brush: 'hover' });
  }
  cg.setAutoShapes(shapes);
}

function updateUrl() {
  const h = state.line.slice(0, state.cursor).join(',');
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

$('history').addEventListener('click', e => {
  const b = e.target.closest('button[data-ply]');
  if (b) go(+b.dataset.ply);
});
$('bands').addEventListener('click', e => {
  const b = e.target.closest('.band');
  if (!b) return;
  e.stopPropagation(); // the buttons are re-rendered, so don't let the outside-click check see a detached target
  const i = +b.dataset.band;
  if (state.pick === null) { state.range = [i, i]; state.pick = i; }
  else { state.range = [Math.min(i, state.pick), Math.max(i, state.pick)]; state.pick = null; }
  localStorage.setItem(STORE, JSON.stringify(state.range));
  render();
});
$('btn-start').onclick = () => go(0);
$('btn-back').onclick = () => go(state.cursor - 1);
$('btn-fwd').onclick = () => go(state.cursor + 1);
$('btn-end').onclick = () => go(state.line.length);
$('btn-flip').onclick = () => { state.orientation = state.orientation === 'white' ? 'black' : 'white'; render(); };
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('rating-pop').hidden) { openRating(false); return; }
  if (e.target.closest('input, textarea')) return;
  if (e.key === 'ArrowLeft') go(state.cursor - 1);
  else if (e.key === 'ArrowRight') go(state.cursor + 1);
  else if (e.key === 'Home') go(0);
  else if (e.key === 'End') go(state.line.length);
  else if (e.key === 'f') $('btn-flip').click();
  else return;
  e.preventDefault();
});

// ---------- opening finder ----------
const QUICK = [
  ['Italian Game', 'e4 e5 Nf3 Nc6 Bc4', true],
  ['Ruy Lopez', 'e4 e5 Nf3 Nc6 Bb5', true],
  ['Caro-Kann', 'e4 c6', true],
  ['Sicilian Najdorf', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6', true],
  ['French', 'e4 e6'],
  ['Scandinavian', 'e4 d5'],
  ["Queen's Gambit", 'd4 d5 c4'],
  ['London System', 'd4 d5 Bf4'],
  ["King's Indian", 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6'],
];
$('quick').innerHTML = '<span class="hint">Popular:</span>' + QUICK.map(([n, m, f], i) =>
  `<button class="chip${f ? ' featured' : ''}" data-q="${i}" title="${m}">${esc(n)}</button>`).join('');
$('quick').addEventListener('click', e => {
  const b = e.target.closest('.chip');
  if (b) loadLine(QUICK[+b.dataset.q][1]);
});

function loadLine(moves) {
  state.line = moves.split(' ');
  state.cursor = state.line.length;
  render();
  if (innerWidth <= 900) document.querySelector('.board-card').scrollIntoView({ behavior: 'smooth' });
}

let openings = null, results = [], sel = -1;
const norm = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/['’]/g, '');
async function loadOpenings() {
  if (!openings) {
    // data/openings.json comes with each data build; openings.json is the fallback copy in the repo.
    let r = await fetch('data/openings.json');
    if (!r.ok) r = await fetch('openings.json');
    openings = r.ok ? (await r.json()).map(o => ({ eco: o[0], name: o[1], moves: o[2], games: o[3], key: norm(o[0] + ' ' + o[1]) })) : [];
  }
  return openings;
}
function moveText(moves) {
  return moves.split(' ').map((m, i) => (i % 2 === 0 ? `${i / 2 + 1}.${m}` : m)).join(' ');
}
async function search(q) {
  const words = norm(q).split(/\s+/).filter(Boolean);
  const box = $('search-results');
  if (!words.length) { box.hidden = true; $('search').setAttribute('aria-expanded', 'false'); return; }
  const list = await loadOpenings();
  results = list.filter(o => words.every(w => o.key.includes(w))).slice(0, 8);
  sel = results.length ? 0 : -1;
  box.innerHTML = results.length ? results.map((o, i) => `
    <li role="option" data-i="${i}" aria-selected="${i === sel}">
      <span class="eco">${o.eco}</span><span class="r-name">${esc(o.name)}</span>
      <span class="r-games">${fmtCount(o.games)}</span><span class="r-moves">${esc(moveText(o.moves))}</span>
    </li>`).join('') : '<li class="r-empty">No opening by that name in the data.</li>';
  box.hidden = false;
  $('search').setAttribute('aria-expanded', 'true');
}
function pickResult(i) {
  const o = results[i];
  if (!o) return;
  $('search').value = '';
  $('search-results').hidden = true;
  $('search').blur();
  loadLine(o.moves);
}
$('search').addEventListener('focus', loadOpenings);
$('search').addEventListener('input', e => search(e.target.value));
$('search').addEventListener('keydown', e => {
  const items = [...$('search-results').querySelectorAll('li[data-i]')];
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!items.length) return;
    sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((li, i) => li.setAttribute('aria-selected', String(i === sel)));
    items[sel].scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter') { e.preventDefault(); pickResult(sel); }
  else if (e.key === 'Escape') { $('search-results').hidden = true; }
});
$('search-results').addEventListener('mousedown', e => {
  const li = e.target.closest('li[data-i]');
  if (li) { e.preventDefault(); pickResult(+li.dataset.i); }
});
$('search').addEventListener('blur', () => setTimeout(() => { $('search-results').hidden = true; }, 100));

// ---------- start ----------
(async () => {
  try {
    const meta = await data.init();
    const months = meta.months.length > 1 ? `${meta.months[0]} to ${meta.months[meta.months.length - 1]}` : meta.months[0];
    $('intro-sub').textContent = `What real players at your rating actually play, and how it turns out. Based on ${fmtCount(meta.games_kept)} rated blitz, rapid and classical games on Lichess.`;
    $('data-credit').innerHTML = `Game data: <a href="https://database.lichess.org/" rel="noopener">Lichess open database</a> (CC0), ${months}, ${meta.games_kept.toLocaleString()} games · updated ${meta.built}.`;
    // Restore a line from the URL (#e4,e5,Nf3)
    const fromUrl = decodeURIComponent(location.hash.slice(1)).split(',').filter(Boolean);
    const g = new Chess();
    for (const san of fromUrl) { try { g.move(san); state.line.push(san); } catch { break; } }
    state.cursor = state.line.length;
    cg.set({ animation: { enabled: false } }); // don't animate from the start position on load
    render();
    cg.set({ animation: { enabled: true } });
    if (firstVisit) { $('pop-welcome').hidden = false; openRating(true); }
  } catch (err) {
    $('moves').innerHTML = `<li class="empty-state"><strong>Data not available</strong>${esc(String(err.message || err))}</li>`;
  }
})();
