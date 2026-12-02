import type { Settings } from './mygo';

/** The preferences, the same in every window; the editor's plugins read them as they run. */
export const settings: Settings = {
  fontSize: 16, lineWidth: 860, theme: 'default', appearance: 'system', autosave: true,
  imageDir: 'assets', spellcheck: false, focus: false, typewriter: false,
};

/** Takes new preferences and gives the page their look. */
export function applySettings(next: Settings) {
  const refresh = settings.fontSize !== next.fontSize || settings.lineWidth !== next.lineWidth ||
    settings.theme !== next.theme || settings.appearance !== next.appearance ||
    settings.spellcheck !== next.spellcheck || settings.focus !== next.focus;
  Object.assign(settings, next);
  const root = document.documentElement;
  const size = `${next.fontSize}px`, width = next.lineWidth ? `${next.lineWidth}px` : 'none';
  if (root.style.getPropertyValue('--fs') !== size) root.style.setProperty('--fs', size);
  if (root.style.getPropertyValue('--measure') !== width) root.style.setProperty('--measure', width);
  if (root.dataset.theme !== next.theme) root.dataset.theme = next.theme;
  return refresh;
}
