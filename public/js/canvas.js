// Canvas, where more than one screen needs it.

import { api } from './api.js';
import { confirmDialog, plural, toast, toastError } from './ui.js';

/** Leaves a course out, after asking if that takes tasks away. Returns whether it did. */
export async function leaveOutCourse({ id, name, count }) {
  const yours = 'something of yours: time, notes or files';
  const what = count === 1 ? `Its open task goes, unless it holds ${yours}.` : `Its ${count} open tasks go, except any that hold ${yours}.`;
  if (count && !(await confirmDialog(`Leave out ${name}? ${what}`, { confirmLabel: 'Leave out' }))) return false;
  try {
    const { removed, kept } = await api.patch(`/api/canvas/courses/${id}`, { use: false });
    toast(`${name} is left out.${removed ? ` ${plural(removed, 'task')} removed.` : ''}${kept ? ` ${kept} kept.` : ''}`);
    return true;
  } catch (err) {
    toastError(err);
    return false;
  }
}
