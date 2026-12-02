import { translateLabels } from './i18n';
import { messages as t } from './locales';
import { events, Host, type Settings } from './mygo';
import markup from './prefs.html?raw';
import { settings } from './settings';

/** The settings dialog: every change is sent to Go at once, which tells all windows. */
export function createPrefs(report: (err: unknown) => void) {
  const template = document.createElement('template');
  template.innerHTML = markup;
  const dialog = template.content.querySelector('dialog')!;
  translateLabels(dialog);
  document.getElementById('app')!.append(dialog);
  const form = dialog.querySelector('form')!;
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  const language = form.elements.namedItem('language') as HTMLSelectElement;
  events.language.on((choice) => { language.value = choice; });
  let width = 860; // the line width to go back to from filling the window

  function fill() {
    for (const name of ['theme', 'appearance', 'imageDir'] as const) field(name).value = settings[name];
    for (const name of ['autosave', 'spellcheck', 'focus', 'typewriter'] as const) field(name).checked = settings[name];
    if (settings.lineWidth) width = settings.lineWidth;
    field('fontSize').value = String(settings.fontSize);
    field('lineWidth').value = String(width);
    field('fullWidth').checked = !settings.lineWidth;
    field('lineWidth').disabled = !settings.lineWidth;
    // Paper and graphite are of one appearance.
    field('appearance').disabled = settings.theme === 'paper' || settings.theme === 'graphite';
    (field('fontSize').nextElementSibling as HTMLOutputElement).value = `${settings.fontSize} px`;
    (field('lineWidth').nextElementSibling as HTMLOutputElement).value = settings.lineWidth ? `${settings.lineWidth} px` : t.filledWidth();
  }

  form.addEventListener('input', (event) => {
    if (event.target === language) {
      void Host.setLanguage(language.value).catch(report);
      return;
    }
    const next: Settings = {
      theme: field('theme').value, appearance: field('appearance').value, imageDir: field('imageDir').value,
      fontSize: Number(field('fontSize').value), lineWidth: field('fullWidth').checked ? 0 : Number(field('lineWidth').value),
      autosave: field('autosave').checked, spellcheck: field('spellcheck').checked,
      focus: field('focus').checked, typewriter: field('typewriter').checked,
    };
    Host.setSettings(next).catch(report);
  });
  document.getElementById('prefs-css')!.onclick = () => void Host.editCustomCSS().catch(report);

  return {
    open() {
      fill();
      dialog.showModal();
      void Host.language().then((choice) => { language.value = choice; }, report);
    },
    /** The settings changed, here or in another window. */
    refresh() { if (dialog.open) fill(); },
    refreshLocale() {
      translateLabels(dialog);
      if (dialog.open) fill();
    },
  };
}
