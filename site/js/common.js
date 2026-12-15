// Shared by the Openings page (home.js) and the board page (app.js):
// small formatting helpers and the rating menu in the header.
import * as data from './data.js';

export const $ = id => document.getElementById(id);
export const pct = (x, n) => (n ? (100 * x) / n : 0);
export const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export function fmtCount(n) {
  if (n < 1000) return String(n);
  if (n < 1e6) return (n / 1e3).toFixed(n < 1e4 ? 1 : 0).replace(/\.0$/, '') + 'k';
  return (n / 1e6).toFixed(n < 1e7 ? 2 : 1).replace(/\.?0+$/, '') + 'M';
}
export function moveText(moves) {
  return moves.split(' ').map((m, i) => (i % 2 === 0 ? `${i / 2 + 1}.${m}` : m)).join(' ');
}
export const norm = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/['’]/g, '');

export function resultsBar(t, big = false) {
  const w = pct(t.w, t.n), d = pct(t.d, t.n), b = pct(t.b, t.n);
  const lab = (v, min) => (v >= min ? Math.round(v) + '%' : '');
  const title = `White wins ${Math.round(w)}% · Draws ${Math.round(d)}% · Black wins ${Math.round(b)}%`;
  return `<div class="res${big ? ' big' : ''}" title="${title}" aria-label="${title}">
    <span class="w" style="width:${w}%">${lab(w, 11)}</span><span class="d" style="width:${d}%">${lab(d, big ? 12 : 16)}</span><span class="b" style="width:${b}%">${lab(b, 11)}</span></div>`;
}

export function bandLabel(lo, hi) {
  const b = data.getMeta().bands;
  if (lo === hi) return b[lo];
  const from = b[lo].startsWith('<') ? '<' + b[lo].slice(1) : b[lo].split('-')[0];
  const to = b[hi].endsWith('+') ? b[hi] : b[hi].split('-')[1];
  return lo === 0 ? `up to ${to}` : `${from}–${to}`;
}

// ---------- rating menu ----------
const STORE = 'ot.range';
let firstVisit = false;
function loadRange() {
  try {
    const r = JSON.parse(localStorage.getItem(STORE));
    if (Array.isArray(r) && r.length === 2) return r;
  } catch { }
  firstVisit = true;
  return [2, 4]; // 1200-1800 until the user picks
}
export const rating = { range: loadRange(), pick: null };
let onChange = () => {};

function renderBands() {
  const [lo, hi] = rating.range;
  $('bands').innerHTML = data.getMeta().bands.map((b, i) =>
    `<button class="band${i >= lo && i <= hi ? ' on' : ''}" data-band="${i}" aria-pressed="${i >= lo && i <= hi}">${b.replace('-', '–')}</button>`).join('');
  $('band-hint').textContent = rating.pick !== null
    ? 'Now tap a second band to make a range, or tap the same one again for just that band.'
    : `Showing ${bandLabel(lo, hi)}. Tap your band, then a second one to make a range (a range gives more games per position).`;
  $('rating-value').textContent = bandLabel(lo, hi);
}

export function openRating(open) {
  $('rating-pop').hidden = !open;
  $('rating-pill').setAttribute('aria-expanded', String(open));
  if (!open) {
    rating.pick = null;
    $('pop-welcome').hidden = true;
    localStorage.setItem(STORE, JSON.stringify(rating.range));
    renderBands();
  }
}

/** Call after data.init(). `changed` runs whenever the range changes. */
export function mountRating(changed) {
  onChange = changed;
  renderBands();
  $('rating-pill').addEventListener('click', e => { e.stopPropagation(); openRating($('rating-pop').hidden); });
  $('pop-done').addEventListener('click', () => openRating(false));
  document.addEventListener('click', e => {
    if (!$('rating-pop').hidden && !e.target.closest('.rating-menu')) openRating(false);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !$('rating-pop').hidden) openRating(false);
  });
  $('bands').addEventListener('click', e => {
    const b = e.target.closest('.band');
    if (!b) return;
    e.stopPropagation(); // the buttons are re-rendered, so don't let the outside-click check see a detached target
    const i = +b.dataset.band;
    if (rating.pick === null) { rating.range = [i, i]; rating.pick = i; }
    else { rating.range = [Math.min(i, rating.pick), Math.max(i, rating.pick)]; rating.pick = null; }
    localStorage.setItem(STORE, JSON.stringify(rating.range));
    renderBands();
    onChange();
  });
  if (firstVisit) { $('pop-welcome').hidden = false; openRating(true); }
}

// ---------- opening search (used on both pages) ----------
let openings = null;
export async function loadOpenings() {
  if (!openings) {
    // data/openings.json comes with each data build; openings.json is the fallback copy in the repo.
    let r = await fetch('data/openings.json');
    if (!r.ok) r = await fetch('openings.json');
    openings = r.ok ? (await r.json()).map(o => ({ eco: o[0], name: o[1], moves: o[2], games: o[3], key: norm(o[0] + ' ' + o[1]) })) : [];
  }
  return openings;
}

/** Wire a search box + results list. `pick(opening)` runs on Enter/click. */
export function mountSearch(input, box, pick) {
  let results = [], sel = -1;
  async function search(q) {
    const words = norm(q).split(/\s+/).filter(Boolean);
    if (!words.length) { box.hidden = true; input.setAttribute('aria-expanded', 'false'); return; }
    const list = await loadOpenings();
    results = list.filter(o => words.every(w => o.key.includes(w))).slice(0, 8);
    sel = results.length ? 0 : -1;
    box.innerHTML = results.length ? results.map((o, i) => `
      <li role="option" data-i="${i}" aria-selected="${i === sel}">
        <span class="eco">${o.eco}</span><span class="r-name">${esc(o.name)}</span>
        <span class="r-games">${fmtCount(o.games)}</span><span class="r-moves">${esc(moveText(o.moves))}</span>
      </li>`).join('') : '<li class="r-empty">No opening by that name in the data.</li>';
    box.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }
  function choose(i) {
    const o = results[i];
    if (!o) return;
    input.value = '';
    box.hidden = true;
    input.blur();
    pick(o);
  }
  input.addEventListener('focus', loadOpenings);
  input.addEventListener('input', e => search(e.target.value));
  input.addEventListener('keydown', e => {
    const items = [...box.querySelectorAll('li[data-i]')];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!items.length) return;
      sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items.forEach((li, i) => li.setAttribute('aria-selected', String(i === sel)));
      items[sel].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') { e.preventDefault(); choose(sel); }
    else if (e.key === 'Escape') { box.hidden = true; }
  });
  box.addEventListener('mousedown', e => {
    const li = e.target.closest('li[data-i]');
    if (li) { e.preventDefault(); choose(+li.dataset.i); }
  });
  input.addEventListener('blur', () => setTimeout(() => { box.hidden = true; }, 100));
}

export function footerCredit(meta) {
  const months = meta.months.length > 1 ? `${meta.months[0]} to ${meta.months[meta.months.length - 1]}` : meta.months[0];
  $('data-credit').innerHTML = `Game data: <a href="https://database.lichess.org/" rel="noopener">Lichess open database</a> (CC0), ${months}, ${meta.games_kept.toLocaleString()} games · updated ${meta.built}.`;
}
