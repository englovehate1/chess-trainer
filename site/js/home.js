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
          <div class="op-card" data-id="${op.id}">
            <a class="oc-name stretched" href="${boardLink(op.start)}">${esc(op.name)}</a>
            <span class="oc-moves">${esc(moveText(op.start))}</span>
            <span class="oc-tag">${esc(op.tagline)}</span>
            <span class="oc-stats" id="st-${op.id}"><span class="oc-games">&nbsp;</span></span>
            <span class="oc-actions"><span class="oc-learn">Learn ›</span><a class="oc-practice" href="practice.html?o=${op.id}">Practise ▸</a></span>
          </div>`).join('')}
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

// Every opening family in the data as one compact tile; variations live on the board page.
const FILTERS = [
  ['all', 'All', () => true],
  ['white', 'For White', f => f.side === 'white'],
  ['e4', 'For Black vs 1.e4', f => f.side === 'black' && f.first === 'e4'],
  ['d4', 'For Black vs 1.d4', f => f.side === 'black' && f.first === 'd4'],
  ['other', 'Other first moves', f => f.first !== 'e4' && f.first !== 'd4'],
  ['gambit', 'Gambits', f => /gambit/i.test(f.name) && !/declined/i.test(f.name)],
];
const TOP = 30;
let fams = [], filter = 'all', showAll = false;

async function buildFamilies() {
  const list = await loadOpenings();
  const map = new Map();
  for (const o of list) {
    const name = o.name.split(':')[0];
    if (!map.has(name)) map.set(name, { name, games: 0, count: 0, base: o });
    const f = map.get(name);
    f.games += o.games;
    f.count++;
    if (o.moves.split(' ').length < f.base.moves.split(' ').length) f.base = o;
  }
  fams = [...map.values()].sort((a, b) => b.games - a.games).map(f => {
    const plies = f.base.moves.split(' ');
    // The side that made the defining move: odd number of plies = White's choice.
    return { ...f, side: plies.length % 2 ? 'white' : 'black', first: plies[0] };
  });
  $('all-count').textContent = `${list.length.toLocaleString()} named openings in ${fams.length} families. Open one to see its variations on the board. Game counts are all ratings.`;
  $('fam-filters').innerHTML = FILTERS.map(([id, label]) =>
    `<button class="chip${id === filter ? ' on' : ''}" data-f="${id}" aria-pressed="${id === filter}">${label}</button>`).join('');
  renderFamilies();
}

function renderFamilies() {
  const test = FILTERS.find(f => f[0] === filter)[2];
  const shown = fams.filter(test);
  const list = showAll ? shown : shown.slice(0, TOP);
  const sideLabel = f => (f.side === 'white' ? 'For White' : 'For Black');
  $('families').innerHTML = list.map(f => `
    <a class="fam-tile" href="${boardLink(f.base.moves)}">
      <span class="ft-name">${esc(f.name)}</span>
      <span class="ft-meta"><span>${esc(moveText(f.base.moves))}</span></span>
      <span class="ft-meta"><span class="ft-side ${f.side}">${sideLabel(f)}</span><span>${fmtCount(f.games)} games</span>${f.count > 1 ? `<span>${f.count} variations</span>` : ''}</span>
    </a>`).join('') +
    (shown.length > list.length ? `<button class="more-btn" id="more-fams">Show all ${shown.length}</button>` : '');
  const more = $('more-fams');
  if (more) more.onclick = () => { showAll = true; renderFamilies(); };
}
$('fam-filters').addEventListener('click', e => {
  const b = e.target.closest('[data-f]');
  if (!b) return;
  filter = b.dataset.f;
  showAll = false;
  $('fam-filters').querySelectorAll('[data-f]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
  renderFamilies();
});

mountSearch($('search'), $('search-results'), o => { location.href = boardLink(o.moves); });

(async () => {
  try {
    const [meta, list] = await Promise.all([data.init(), curated.load()]);
    ops = list.map(op => ({ ...op, start: op.start || op.roots[0], tagline: op.tagline || op.concept.split('. ')[0] + '.' }));
    footerCredit(meta);
    $('intro-sub').textContent = `Pick an opening to learn it, or explore freely from the start. Moves and results come from ${fmtCount(meta.games_kept)} rated Lichess games, filtered to your rating.`;
    mountRating(renderStats);
    renderCards();
    buildFamilies();
  } catch (err) {
    $('groups').innerHTML = `<p class="empty-state"><strong>Data not available</strong>${esc(String(err.message || err))}</p>`;
  }
})();
