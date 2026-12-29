// The semester form: dates, breaks and every course on one page. Saving it
// makes a project, the class times and the final exam for each course. Open it
// again to add or drop a course. And the small dialog for a single break.

import { api } from './api.js';
import { confirmDialog, fmtDate, html, openDialog, plural, raw, ruleText, toast, todayISO } from './ui.js';

const DAYS = [['sun', 'Su', 'Sunday'], ['mon', 'Mo', 'Monday'], ['tue', 'Tu', 'Tuesday'], ['wed', 'We', 'Wednesday'], ['thu', 'Th', 'Thursday'], ['fri', 'Fr', 'Friday'], ['sat', 'Sa', 'Saturday']];

/** "Jan 19 - May 7, 2027", or one day. */
export function dateSpan(from, to) {
  const short = { month: 'short', day: 'numeric' };
  if (from === to) return fmtDate(from, { weekday: 'short', ...short });
  return `${fmtDate(from, short)} - ${fmtDate(to, short)}`;
}

/** "Spring 2027", from the first day of classes. */
function nameFor(date) {
  const [y, m] = date.split('-').map(Number);
  return `${m <= 4 ? 'Spring' : m <= 7 ? 'Summer' : m <= 11 ? 'Fall' : 'Winter'} ${y}`;
}

function breakRow(b = {}) {
  return html`
    <li class="break-row" data-break="${b.id ?? ''}">
      <label>Name<input data-title maxlength="100" value="${b.title ?? ''}" placeholder="Spring break" /></label>
      <label>First day off<input type="date" data-from value="${b.start_date ?? ''}" /></label>
      <label>Last day off<input type="date" data-to value="${b.end_date ?? ''}" /></label>
      <button type="button" class="btn btn-small btn-ghost" data-drop-break>Remove</button>
    </li>`;
}

function meetingRow(m, order, { extra = false } = {}) {
  if (m.summary) {
    return html`<li class="meeting" data-meeting="${m.id}" data-summary="1"><span class="meeting-set">${m.label ? `${m.label}: ` : ''}${ruleText(m.summary)}<small class="muted"> (change it in Routine)</small></span></li>`;
  }
  const on = m.weekdays ?? [];
  return html`
    <li class="meeting" data-meeting="${m.id ?? ''}">
      ${extra || m.label ? html`<label class="meeting-what">What<input data-label maxlength="60" value="${m.label ?? ''}" placeholder="lab" /></label>` : ''}
      <fieldset class="day-toggles">
        <legend>Days</legend>
        ${order.map(([k, short, long]) => html`<label title="${long}"><input type="checkbox" data-day="${k}" aria-label="${long}" ${on.includes(k) ? raw('checked') : ''} /><span aria-hidden="true">${short}</span></label>`)}
      </fieldset>
      <label>Starts<input type="time" data-start value="${m.start_time ?? ''}" /></label>
      <label>Ends<input type="time" data-end value="${m.end_time ?? ''}" /></label>
      <label class="meeting-room">Room<input data-room maxlength="200" value="${m.room ?? ''}" /></label>
      ${extra ? html`<button type="button" class="btn btn-small btn-ghost" data-drop-meeting>Remove</button>` : ''}
    </li>`;
}

function courseCard(c, order) {
  const exam = c.exam ?? {};
  const meetings = c.meetings?.length ? c.meetings : [{}];
  return html`
    <li class="course" data-course="${c.project_id ?? ''}">
      <div class="course-head">
        <label class="course-name">Course<input data-name maxlength="200" value="${c.title ?? ''}" placeholder="MATH 221" /></label>
        <button type="button" class="btn btn-small btn-ghost" data-drop-course>Remove course</button>
      </div>
      <ul class="meetings">${meetings.map((m, i) => meetingRow(m, order, { extra: i > 0 }))}</ul>
      <button type="button" class="btn btn-small" data-add-meeting>+ Lab or discussion</button>
      <div class="exam">
        <span class="exam-label">Final exam <small>(optional)</small></span>
        <label>Date<input type="date" data-exam-date value="${exam.date ?? ''}" /></label>
        <label>Starts<input type="time" data-exam-start value="${exam.start_time ?? ''}" /></label>
        <label>Ends<input type="time" data-exam-end value="${exam.end_time ?? ''}" /></label>
        <label class="meeting-room">Room<input data-exam-room maxlength="200" value="${exam.room ?? ''}" /></label>
      </div>
    </li>`;
}

/** Which repeating events stop during breaks. The answer is kept with each event, so it holds for every break. */
function stopsField(rules, legend) {
  if (!rules.length) return '';
  return html`
    <fieldset class="stops">
      <legend>${legend}</legend>
      ${rules.map((r) => html`<label class="check"><input type="checkbox" data-stops="${r.id}" ${r.pauses ? raw('checked') : ''} /> <span>${r.title} <small class="muted">${ruleText(r.summary)}</small></span></label>`)}
    </fieldset>`;
}

async function saveStops(dlg, rules) {
  for (const r of rules) {
    const on = dlg.querySelector(`[data-stops="${r.id}"]`).checked;
    if (on !== !!r.pauses) await api.patch(`/api/recurring/${r.id}`, { pauses: on });
  }
}

const upcomingRules = async () => (await api.get('/api/recurring')).filter((r) => !r.end_date || r.end_date >= todayISO());

const val = (el, name) => el.querySelector(`[data-${name}]`)?.value.trim() ?? '';

function readForm(dlg) {
  return {
    title: dlg.querySelector('[name=title]').value,
    start_date: dlg.querySelector('[name=start_date]').value,
    end_date: dlg.querySelector('[name=end_date]').value,
    breaks: [...dlg.querySelectorAll('.break-row')].map((el) => ({ id: Number(el.dataset.break) || undefined, title: val(el, 'title'), start_date: val(el, 'from'), end_date: val(el, 'to') })),
    courses: [...dlg.querySelectorAll('.course')].map((el) => ({
      project_id: Number(el.dataset.course) || undefined,
      title: val(el, 'name'),
      meetings: [...el.querySelectorAll('.meeting')].map((m) =>
        m.dataset.summary
          ? { id: Number(m.dataset.meeting), summary: true }
          : {
              id: Number(m.dataset.meeting) || undefined,
              label: val(m, 'label'),
              weekdays: [...m.querySelectorAll('[data-day]:checked')].map((d) => d.dataset.day),
              start_time: val(m, 'start'),
              end_time: val(m, 'end'),
              room: val(m, 'room'),
            }),
      exam: { date: val(el, 'exam-date'), start_time: val(el, 'exam-start'), end_time: val(el, 'exam-end'), room: val(el, 'exam-room') },
    })),
  };
}

/** The whole form, empty for a new semester or filled in for one you saved. */
export async function openSemesterDialog({ id = null, weekStart = 'sun', onSaved } = {}) {
  const s = id ? await api.get(`/api/semesters/${id}`) : { title: '', start_date: '', end_date: '', breaks: [], courses: [] };
  // Classes and shifts entered in Routine, outside any semester. Those of a course always stop.
  const others = (await upcomingRules()).filter((r) => !r.project_id);
  const order = weekStart === 'mon' ? [...DAYS.slice(1), DAYS[0]] : DAYS;
  const removed = { courses: [], breaks: [] };
  const { dlg } = openDialog({
    title: id ? s.title : 'New semester',
    wide: 'x',
    submitLabel: 'Save semester',
    extraActions: id ? html`<button type="button" class="btn btn-ghost-danger" data-delete>Delete semester</button>` : '',
    body: html`
      <div class="grid-3">
        <label>First day of classes<input type="date" name="start_date" value="${s.start_date}" autofocus /></label>
        <label>Last day of classes<input type="date" name="end_date" value="${s.end_date}" /></label>
        <label>Name<input name="title" maxlength="100" value="${s.title}" placeholder="Spring 2027" /></label>
      </div>
      <h3>Breaks and holidays</h3>
      <ul class="break-rows">${(s.breaks.length ? s.breaks : [{}]).map(breakRow)}</ul>
      <div><button type="button" class="btn btn-small" data-add-break>+ Break or holiday</button></div>
      ${stopsField(others, 'These stop during breaks too')}
      <h3>Courses</h3>
      <ul class="courses">${(s.courses.length ? s.courses : [{}]).map((c) => courseCard(c, order))}</ul>
      <div><button type="button" class="btn btn-small" data-add-course>+ Course</button></div>`,
    onSubmit: async () => {
      const form = { ...readForm(dlg), removed_courses: removed.courses, removed_breaks: removed.breaks };
      const saved = id ? await api.patch(`/api/semesters/${id}`, form) : await api.post('/api/semesters', form);
      await saveStops(dlg, others);
      toast(`${saved.title} saved with ${plural(saved.courses.length, 'course')}${saved.breaks.length ? ` and ${plural(saved.breaks.length, 'break')}` : ''}.`);
      await onSaved?.();
    },
    onOpen: (d, close) => {
      d.querySelector('[data-delete]')?.addEventListener('click', async () => {
        if (!(await confirmDialog(`Delete ${s.title}? Its class times and final exams go. Course projects are archived, and the ones with nothing in them are deleted. Breaks stay.`))) return;
        await api.del(`/api/semesters/${id}`);
        close();
        toast(`${s.title} deleted`);
        onSaved?.();
      });
    },
  });

  const form = dlg.querySelector('form');
  const changed = () => (form.dataset.changed = '1');
  const add = (list, row, focus) => {
    dlg.querySelector(list).insertAdjacentHTML('beforeend', String(row));
    dlg.querySelector(list).lastElementChild.querySelector(focus).focus();
  };

  // The name follows the first day until you type one.
  const name = dlg.querySelector('[name=title]');
  dlg.querySelector('[name=start_date]').addEventListener('change', (e) => {
    if (e.target.value && (!name.value || /^(Spring|Summer|Fall|Winter) \d{4}$/.test(name.value))) name.value = nameFor(e.target.value);
  });
  // Choosing a break's first day fills in the last one, for a single day off.
  dlg.addEventListener('change', (e) => {
    changed();
    if (!e.target.matches('[data-from]')) return;
    const to = e.target.closest('.break-row').querySelector('[data-to]');
    if (!to.value || to.value < e.target.value) to.value = e.target.value;
  });
  // In a form this long, Enter moves on instead of saving half of it.
  dlg.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.matches('input')) return;
    e.preventDefault();
    const fields = [...dlg.querySelectorAll('.dialog-body input, .dialog-body button')].filter((el) => el.offsetParent);
    fields[fields.indexOf(e.target) + 1]?.focus();
  });
  dlg.addEventListener('click', async (e) => {
    const on = (sel) => e.target.closest(sel);
    if (on('[data-add-break]')) return add('.break-rows', breakRow(), '[data-title]');
    if (on('[data-add-course]')) return add('.courses', courseCard({}, order), '[data-name]');
    if (on('[data-add-meeting]')) {
      const list = on('.course').querySelector('.meetings');
      list.insertAdjacentHTML('beforeend', String(meetingRow({}, order, { extra: true })));
      list.lastElementChild.querySelector('[data-label]').focus();
      return;
    }
    if (on('[data-drop-meeting]')) {
      on('.meeting').remove();
      return changed();
    }
    if (on('[data-drop-break]')) {
      const row = on('.break-row');
      if (row.dataset.break) removed.breaks.push(Number(row.dataset.break));
      row.remove();
      return changed();
    }
    if (on('[data-drop-course]')) {
      const card = on('.course');
      const project = Number(card.dataset.course);
      if (project) {
        const sure = await confirmDialog(`Remove ${val(card, 'name') || 'this course'} when you save? Its class times and final exam go. Its project is archived, or deleted if nothing is in it.`, { confirmLabel: 'Remove' });
        if (!sure) return;
        removed.courses.push(project);
      }
      card.remove();
      changed();
    }
  });
}

/** One break. Also asks what stops during breaks, because a class only pauses when it is marked to. */
export async function openBreakDialog({ brk = null, onSaved } = {}) {
  const rules = await upcomingRules();
  const { dlg } = openDialog({
    title: brk ? 'Edit break' : 'New break',
    body: html`
      <label>Name<input name="title" maxlength="100" value="${brk?.title ?? ''}" placeholder="Spring break" autofocus /></label>
      <div class="grid-2">
        <label>First day off<input type="date" name="start_date" value="${brk?.start_date ?? ''}" /></label>
        <label>Last day off<input type="date" name="end_date" value="${brk?.end_date ?? ''}" /></label>
      </div>
      ${stopsField(rules, 'Stops during every break')}`,
    extraActions: brk ? html`<button type="button" class="btn btn-ghost-danger" data-delete>Delete</button>` : '',
    onSubmit: async (v) => {
      const data = { title: v.title, start_date: v.start_date, end_date: v.end_date };
      if (brk) await api.patch(`/api/breaks/${brk.id}`, data);
      else await api.post('/api/breaks', data);
      await saveStops(dlg, rules);
      toast(brk ? 'Break saved' : 'Break added');
      onSaved?.();
    },
    onOpen: (d, close) => {
      const [from, to] = [d.querySelector('[name=start_date]'), d.querySelector('[name=end_date]')];
      from.addEventListener('change', () => {
        if (!to.value || to.value < from.value) to.value = from.value;
      });
      d.querySelector('[data-delete]')?.addEventListener('click', async () => {
        await api.del(`/api/breaks/${brk.id}`);
        close();
        toast(`${brk.title} deleted. Classes on those days are back.`);
        onSaved?.();
      });
    },
  });
}
