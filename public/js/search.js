// The search box in the top bar. Typing shows the best matches from each
// part of the planner under it. Arrow keys move through them, Enter opens one
// (or the full results page when none is picked) and Escape closes the list.
// Press / or Ctrl+K anywhere to jump to the box. The results page uses the
// same rows.

import { api } from './api.js';
import { esc, fmtDate, fmtTime, html, money, raw, relativeDay, ruleText } from './ui.js';

export const GROUP_LABELS = { tasks: 'Tasks', projects: 'Projects', calendar: 'Calendar', money: 'Money', map: 'Map of you' };
const KIND_LABELS = { event: 'Event', repeat: 'Repeats', session: 'Session', bill: 'Bill', transaction: 'Ledger' };
const STATUS_LABELS = { done: 'Done', dropped: 'Dropped', completed: 'Finished', archived: 'Archived', skipped: 'Skipped' };
const DROPDOWN_LIMIT = 4;
const MIN_QUERY = 2;

export const searchHref = (q) => `#/search/${encodeURIComponent(q)}`;

/** Where a result opens. */
export function hrefFor(item) {
  switch (item.kind) {
    case 'task':
      return `#/tasks/${item.id}`;
    case 'project':
      return `#/projects/${item.id}`;
    case 'event':
    case 'session':
      return `#/calendar/week/${item.start.slice(0, 10)}`;
    case 'repeat':
      return '#/calendar/routine';
    case 'bill':
      return '#/money/setup';
    case 'transaction':
      return `#/money/month/${item.month}${item.description ? `/${encodeURIComponent(item.description)}` : ''}`;
    case 'note':
      return `obsidian://open?path=${encodeURIComponent(item.full_path)}`;
    default:
      return '#/overview';
  }
}

/** Text with the matched words in <mark>. ranges: [start, end] pairs from the server. */
export function marked(text, ranges = []) {
  const s = String(text ?? '');
  let out = '';
  let at = 0;
  for (const [a, b] of ranges) {
    if (a < at || b <= a) continue;
    out += `${esc(s.slice(at, a))}<mark>${esc(s.slice(a, b))}</mark>`;
    at = b;
  }
  return raw(out + esc(s.slice(at)));
}

function meta(item) {
  const status = STATUS_LABELS[item.status];
  switch (item.kind) {
    case 'task':
      return [item.project_title, status ?? (item.due_date ? `Due ${relativeDay(item.due_date)}` : '')];
    case 'project':
      return [status ?? (item.target_date ? `Deadline ${fmtDate(item.target_date, { month: 'short', day: 'numeric' })}` : '')];
    case 'event':
      return [`${fmtDate(item.start.slice(0, 10))}, ${fmtTime(item.start)}`];
    case 'session':
      return [`${fmtDate(item.start.slice(0, 10))}, ${fmtTime(item.start)}`, status];
    case 'repeat':
      return [ruleText(item.summary)];
    case 'bill':
      return [money(item.amount_cents), item.active ? '' : 'Not active'];
    case 'transaction':
      return [fmtDate(item.date, { month: 'short', day: 'numeric', year: 'numeric' }), `${item.direction === 'income' ? '+' : ''}${money(item.amount_cents)}`];
    case 'note':
      return ['Opens in Obsidian'];
    default:
      return [];
  }
}

/** One result as a link. Shared by the dropdown and the results page. */
export function resultItem(item, { index = null, tag = false } = {}) {
  const info = meta(item).filter(Boolean).join(' · ');
  const label = item.snippet_label ? `${item.snippet_label}${item.snippet_date ? `, ${fmtDate(item.snippet_date, { month: 'short', day: 'numeric' })}` : ''}` : '';
  return html`
    <a class="sr-item ${item.status && STATUS_LABELS[item.status] ? 'is-closed' : ''}" href="${hrefFor(item)}" role="option"
       ${index === null ? '' : raw(`id="sr-opt-${index}" data-index="${index}"`)}>
      <span class="sr-title">${tag && KIND_LABELS[item.kind] ? html`<span class="tag">${KIND_LABELS[item.kind]}</span> ` : ''}${marked(item.title, item.title_marks)}</span>
      ${info ? html`<span class="sr-meta">${info}</span>` : ''}
      ${item.snippet ? html`<span class="sr-snip">${label ? html`<span class="sr-label">${label}:</span> ` : ''}${marked(item.snippet, item.snippet_marks)}</span>` : ''}
    </a>`;
}

/** Groups mix kinds in Calendar and Money, so those rows say what they are. */
export const taggedGroup = (group) => group === 'calendar' || group === 'money';

export function initSearch() {
  const box = document.querySelector('.search');
  const input = document.getElementById('search-input');
  const pop = document.getElementById('search-pop');
  let ticket = 0;
  let timer = null;
  let active = -1;
  // The top bar blurs what is behind it, which would trap a fixed list inside it.
  document.body.append(pop);

  const options = () => [...pop.querySelectorAll('[role=option]')];

  const place = () => {
    // Fixed to the window, so the list can be wider than the box and never runs off screen.
    const r = input.getBoundingClientRect();
    const width = Math.min(560, window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8));
    Object.assign(pop.style, { top: `${Math.round(r.bottom + 8)}px`, left: `${Math.round(left)}px`, width: `${width}px` });
  };

  const close = () => {
    pop.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  };

  const open = () => {
    place();
    pop.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };

  const setActive = (i) => {
    const list = options();
    if (!list.length) return;
    active = (i + list.length) % list.length;
    list.forEach((el, k) => el.classList.toggle('active', k === active));
    const el = list[active];
    input.setAttribute('aria-activedescendant', el.id);
    el.scrollIntoView({ block: 'nearest' });
  };

  const show = (result) => {
    if (!result.total) {
      pop.innerHTML = String(html`<p class="sr-empty">Nothing matches “${result.query}”.</p>`);
      return open();
    }
    let index = 0;
    pop.innerHTML = String(html`
      ${result.groups.map((g) => html`
        <div class="sr-group" role="group" aria-label="${GROUP_LABELS[g.group]}">
          <div class="sr-head">${GROUP_LABELS[g.group]} <span class="count">${g.total}</span></div>
          ${g.items.map((item) => resultItem(item, { index: index++, tag: taggedGroup(g.group) }))}
        </div>`)}
      <a class="sr-all" id="sr-opt-${index}" role="option" href="${searchHref(result.query)}">Show all ${result.total} results ›</a>`);
    active = -1;
    open();
  };

  const run = async () => {
    const q = input.value.trim();
    if (q.length < MIN_QUERY) return close();
    const mine = (ticket += 1);
    try {
      const result = await api.get('/api/search', { q, limit: DROPDOWN_LIMIT });
      if (mine !== ticket || document.activeElement !== input) return; // a newer search, or the user left
      show(result);
    } catch {
      if (mine === ticket) close();
    }
  };

  const finish = () => {
    close();
    input.value = '';
    input.blur();
  };

  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(run, 120);
  });
  input.addEventListener('focus', () => {
    if (input.value.trim().length >= MIN_QUERY) run();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (pop.hidden) return run();
      setActive(active === -1 && e.key === 'ArrowUp' ? -1 : active + (e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const q = input.value.trim();
      const el = active >= 0 ? options()[active] : null;
      if (el) {
        el.click();
      } else if (q.length >= MIN_QUERY) {
        close();
        input.blur();
        location.hash = searchHref(q);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (!pop.hidden) close();
      else finish();
    } else if (e.key === 'Tab') {
      close();
    }
  });
  // Clicking a result: the link navigates, the box empties. "Show all" keeps the words.
  pop.addEventListener('click', (e) => {
    const link = e.target.closest('a');
    if (!link) return;
    if (link.classList.contains('sr-all')) {
      close();
      input.blur();
    } else {
      finish();
    }
  });
  pop.addEventListener('mousemove', (e) => {
    const el = e.target.closest('[role=option]');
    if (el) setActive(options().indexOf(el));
  });
  document.addEventListener('pointerdown', (e) => {
    if (!box.contains(e.target) && !pop.contains(e.target)) close();
  });
  window.addEventListener('resize', () => !pop.hidden && place());
  // A refresh of the page under the list must not leave it pointing at old results.
  window.addEventListener('hashchange', () => {
    if (location.hash.startsWith('#/search/') || document.activeElement === input) return;
    close();
    input.value = ''; // the words belonged to the results you just left
  });

  return {
    focus() {
      input.focus();
      input.select();
    },
    /** The results page shows its words in the box. */
    setQuery(q) {
      input.value = q;
    },
  };
}
