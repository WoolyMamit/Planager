// The picture picker, for the Overview banner and for projects: built-in art
// or an image of your own. Your images are stored next to the planner and
// never leave this computer.

import { api } from './api.js';
import { autoPreset, drawPreset, PRESETS } from './art.js';
import { seaScene, SKIES, skyFor } from './sea.js';
import { html, openDialog, raw, toast } from './ui.js';

const ACCEPT = 'image/png,image/jpeg,image/webp,image/gif';
const MAX_MB = 8;

const ownOption = (ref, checked) => html`
  <label class="pic-option pic-own">
    <input type="radio" name="pic" value="${ref}" ${checked ? raw('checked') : ''} />
    <span class="art"><img src="/api/images/${encodeURIComponent(ref.slice(5))}" alt="" /></span>
    <span class="pic-name">Your image</span>
  </label>`;

/**
 * choices: [value, label, svg markup]. current: the stored reference.
 * save(ref) stores the choice and may throw to keep the dialog open.
 */
function openPicker({ title, choices, current, wideArt = false, save }) {
  const known = choices.some(([v]) => v === current);
  openDialog({
    title,
    wide: true,
    submitLabel: 'Use this picture',
    body: html`
      <div class="pic-grid ${wideArt ? 'pic-grid-wide' : ''}" role="radiogroup" aria-label="Pictures">
        ${choices.map(([value, label, art]) => html`
          <label class="pic-option">
            <input type="radio" name="pic" value="${value}" ${value === current || (!known && !current.startsWith('file:') && value === '') ? raw('checked') : ''} />
            <span class="${wideArt ? 'theme-scene' : 'art'}">${raw(art)}</span>
            <span class="pic-name">${label}</span>
          </label>`)}
        ${current.startsWith('file:') ? ownOption(current, true) : ''}
      </div>
      <div class="pic-upload">
        <button type="button" class="btn" data-upload>Use my own image</button>
        <input type="file" accept="${ACCEPT}" hidden data-file />
        <span class="muted small">PNG, JPEG, WebP or GIF, up to ${MAX_MB} MB. It stays on this computer.</span>
      </div>`,
    onOpen: (dlg) => {
      const file = dlg.querySelector('[data-file]');
      const button = dlg.querySelector('[data-upload]');
      const error = dlg.querySelector('.form-error');
      button.addEventListener('click', () => file.click());
      file.addEventListener('change', async () => {
        const chosen = file.files[0];
        file.value = '';
        if (!chosen) return;
        error.hidden = true;
        if (chosen.size > MAX_MB * 1024 * 1024) {
          error.textContent = `That image is ${(chosen.size / 1024 / 1024).toFixed(1)} MB. The limit is ${MAX_MB} MB.`;
          error.hidden = false;
          return;
        }
        button.disabled = true;
        button.textContent = 'Adding...';
        try {
          const { ref } = await api.upload('/api/images', chosen);
          dlg.querySelector('.pic-own')?.remove();
          dlg.querySelector('.pic-grid').insertAdjacentHTML('beforeend', String(ownOption(ref, true)));
          dlg.querySelector('.pic-own input').focus();
        } catch (err) {
          error.textContent = err.message;
          error.hidden = false;
        } finally {
          button.disabled = false;
          button.textContent = 'Use my own image';
        }
      });
    },
    onSubmit: async (v) => {
      const ref = v.pic ?? '';
      if (ref !== current) await save(ref);
    },
  });
}

/** Picture for a project. onSaved runs after the project is updated. */
export function openProjectPicker(project, onSaved) {
  const seed = project.id;
  const auto = autoPreset(seed);
  const choices = [
    ['', 'Automatic', drawPreset(auto, seed)],
    ...PRESETS.filter(([id]) => id !== auto).map(([id, label]) => [`art:${id}`, label, drawPreset(id, seed)]),
  ];
  openPicker({
    title: `Picture for ${project.title}`,
    choices,
    current: project.image ?? '',
    save: async (image) => {
      await api.patch(`/api/projects/${project.id}`, { image });
      toast('Picture changed');
      onSaved?.();
    },
  });
}

/** The Overview banner. era: the theme, for its ship. onSaved runs after settings are updated. */
export function openBannerPicker(current, era, onSaved) {
  const scene = (sky) => seaScene({ era, sky, seed: 3 });
  openPicker({
    title: 'Overview picture',
    // A radar scope shows no sky, so there is nothing to choose between.
    choices: era === 'radar'
      ? [['', 'Radar scope', scene('night')]]
      : [
        ['', 'Follows the time of day', scene(skyFor(new Date().getHours()))],
        ...SKIES.map((id) => [`art:${id}`, `Always ${id}`, scene(id)]),
      ],
    current: era === 'radar' && !current?.startsWith('file:') ? '' : current ?? '',
    wideArt: true,
    save: async (banner) => {
      await api.patch('/api/settings', { appearance: { banner } });
      toast('Picture changed');
      onSaved?.();
    },
  });
}
