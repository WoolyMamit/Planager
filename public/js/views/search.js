// Every result for a search, one card per part of the planner. Opened with
// Enter in the search box or "Show all" under it.

import { api } from '../api.js';
import { GROUP_LABELS, resultItem, taggedGroup } from '../search.js';
import { html, plural } from '../ui.js';

const LIMIT = 50;

function decode(param) {
  try {
    return decodeURIComponent(param ?? '');
  } catch {
    return String(param ?? '');
  }
}

export async function render(root, { params, search }) {
  const q = decode(params[0]).trim();
  search?.setQuery(q);
  if (q.length < 2) {
    root.innerHTML = String(html`
      <header class="page-head"><h1>Search</h1></header>
      <div class="empty-state card">
        <p>Type at least two letters in Search at the top.</p>
        <p class="muted">It looks through tasks with their plans and file names, projects and check-ins, events, bills, the ledger and your map notes.</p>
      </div>`);
    return;
  }
  const result = await api.get('/api/search', { q, limit: LIMIT });
  root.innerHTML = String(html`
    <header class="page-head">
      <h1>Search</h1>
      <p class="muted">${result.total ? `${plural(result.total, 'result')} for “${q}”` : ''}</p>
    </header>
    ${result.total
      ? html`<div class="search-results">${result.groups.map((g) => html`
          <section class="card">
            <header class="card-head"><h2>${GROUP_LABELS[g.group]} <span class="count">${g.total}</span></h2></header>
            <div class="sr-list" role="listbox" aria-label="${GROUP_LABELS[g.group]}">${g.items.map((item) => resultItem(item, { tag: taggedGroup(g.group) }))}</div>
            ${g.total > g.items.length ? html`<p class="muted small">Showing the best ${g.items.length}. Add a word to narrow it down.</p>` : ''}
          </section>`)}</div>`
      : html`<div class="empty-state card">
          <p>Nothing matches “${q}”.</p>
          <p class="muted">Every word has to appear in the item. Try fewer words, or a different spelling.</p>
        </div>`}`);
}
