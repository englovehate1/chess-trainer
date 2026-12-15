// The Openings page: search, the curated openings as cards, and every opening
// in the data grouped by family. Everything links into the board page.
import { Chess } from '../vendor/chess.js/chess.js';
import * as data from './data.js';
import * as curated from './curated.js';
import { $, esc, fmtCount, moveText, resultsBar, bandLabel, rating, mountRating, mountSearch, loadOpenings, footerCredit } from './common.js';

// Old links put the line straight in the home page's hash (#e4,e5): send them to the board.
if (/^#[a-hKQRBNO0-9]/.test(location.hash)) location.replace('board.html' + location.hash);

const epdOf = g => g.fen().split(' ').slice(0, 4).join(' ');
const boardLink = moves => 'board.html#' + moves.split(' ').join(',');

const GROUPS = [
  ['For White', op => op.side === 'white'],
  ['For Black against 1.e4', op => op.side === 'black' && op.start.startsWith('e4')],
  ['For Black against 1.d4', op => op.side === 'black' && op.start.startsWith('d4')],
];

let ops = [];

function renderCards() {
  $('groups').innerHTML = GROUPS.map(([title, test]) => {
    const list = ops.filter(test);
    return list.length ? `
      <section class="group">
        <h3>${title}</h3>
        <div class="cards">${list.map(op => `
          <a class="op-card" href="${boardLink(op.start)}" data-id="${op.id}">
            <span class="oc-name">${esc(op.name)}</span>
            <span class="oc-moves">${esc(moveText(op.start))}</span>
            <span class="oc-tag">${esc(op.tagline)}</span>
            <span class="oc-stats" id="st-${op.id}"><span class="oc-games">&nbsp;</span></span>
          </a>`).join('')}
        </div>
      </section>` : '';
  }).join('');
  renderStats();
}

// Games and results at the user's rating for the move that starts each opening.
async function renderStats() {
  const [lo, hi] = rating.range;
  $('cards-hint').textContent = `Games and results at ${bandLabel(lo, hi)}.`;
  for (const op of ops) {
    const moves = op.start.split(' ');
    const g = new Chess();
    for (const m of moves.slice(0, -1)) g.move(m);
    const counts = await data.node(epdOf(g));
    const c = counts && counts[moves[moves.length - 1]];
    const el = $('st-' + op.id);
    if (!el) continue;
    if (!c) { el.innerHTML = ''; continue; }
    const t = data.tally(c, lo, hi);
    el.innerHTML = `<span class="oc-games">${fmtCount(t.n)} games</span>${resultsBar(t)}`;
  }
}

// Every opening family in the data, biggest first, with its main variations.
async function renderAll() {
  const list = await loadOpenings();
  const fams = new Map();
  for (const o of list) {
    const fam = o.name.split(':')[0];
    if (!fams.has(fam)) fams.set(fam, { name: fam, games: 0, items: [] });
    const f = fams.get(fam);
    f.games += o.games;
    f.items.push(o);
  }
  const sorted = [...fams.values()].sort((a, b) => b.games - a.games);
  const fam = (f, open) => {
    // The family's own entry (the shortest line) is the link on the family name.
    const base = f.items.reduce((a, b) => (b.moves.split(' ').length < a.moves.split(' ').length ? b : a));
    const vars = f.items.filter(o => o !== base).sort((a, b) => b.games - a.games).slice(0, 12);
    return `<details class="family"${open ? ' open' : ''}>
      <summary><span class="f-name">${esc(f.name)}</span><span class="f-games">${fmtCount(f.games)}</span></summary>
      <ul>
        <li><a href="${boardLink(base.moves)}"><span class="v-name">${esc(base.name)}</span><span class="v-moves">${esc(moveText(base.moves))}</span></a></li>
        ${vars.map(o => `<li><a href="${boardLink(o.moves)}"><span class="v-name">${esc(o.name.slice(f.name.length + 2) || o.name)}</span><span class="v-moves">${esc(moveText(o.moves))}</span></a></li>`).join('')}
      </ul>
      ${f.items.length > 13 ? `<p class="hint small">${f.items.length - 13} more in the search above.</p>` : ''}
    </details>`;
  };
  const TOP = 30;
  $('families').innerHTML = sorted.slice(0, TOP).map(f => fam(f)).join('') +
    (sorted.length > TOP ? `<button class="more-btn" id="more-fams">Show all ${sorted.length} families</button>` : '');
  $('all-count').textContent = `${list.length.toLocaleString()} named openings in ${sorted.length} families. Counts are games in the database (all ratings).`;
  const more = $('more-fams');
  if (more) more.onclick = () => { more.remove(); $('families').insertAdjacentHTML('beforeend', sorted.slice(TOP).map(f => fam(f)).join('')); };
}

mountSearch($('search'), $('search-results'), o => { location.href = boardLink(o.moves); });

(async () => {
  try {
    const [meta, list] = await Promise.all([data.init(), curated.load()]);
    ops = list.map(op => ({ ...op, start: op.start || op.roots[0], tagline: op.tagline || op.concept.split('. ')[0] + '.' }));
    footerCredit(meta);
    $('intro-sub').textContent = `Pick an opening to learn it, or explore freely from the start. Moves and results come from ${fmtCount(meta.games_kept)} rated Lichess games, filtered to your rating.`;
    mountRating(renderStats);
    renderCards();
    renderAll();
  } catch (err) {
    $('groups').innerHTML = `<p class="empty-state"><strong>Data not available</strong>${esc(String(err.message || err))}</p>`;
  }
})();
