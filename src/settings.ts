import type { Settings } from './mygo';

/** The preferences, the same in every window; the editor's plugins read them as they run. */
export const settings: Settings = {
  fontSize: 16, lineWidth: 860, theme: 'default', appearance: 'system', autosave: true,
  imageDir: 'assets', spellcheck: false, focus: false, typewriter: false,
};

/** Takes new preferences and gives the page their look. */
export function applySettings(next: Settings) {
  Object.assign(settings, next);
  const root = document.documentElement;
  root.style.setProperty('--fs', `${next.fontSize}px`);
  root.style.setProperty('--measure', next.lineWidth ? `${next.lineWidth}px` : 'none');
  root.dataset.theme = next.theme;
}
