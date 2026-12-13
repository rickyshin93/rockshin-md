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
    for (const name of ['theme', 'appearance'] as const) field(name).value = settings[name];
    if (document.activeElement !== field('imageDir')) field('imageDir').value = settings.imageDir;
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

  // While a native write is in flight, keep the latest form values instead
  // of letting its earlier broadcast reset the controls under the pointer.
  let pending: Settings | undefined, saving: Settings | undefined;
  async function save() {
    if (saving) return;
    try {
      while (pending) {
        saving = pending;
        pending = undefined;
        await Host.setSettings(saving).catch(report);
      }
    } finally {
      saving = undefined;
      if (dialog.open) fill();
    }
  }

  function update(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.name === 'language') {
      void Host.setLanguage(language.value).catch(report);
      return;
    }
    const next = { ...(pending ?? saving ?? settings) };
    switch (input.name) {
      case 'fullWidth': next.lineWidth = input.checked ? 0 : Number(field('lineWidth').value); break;
      case 'fontSize': case 'lineWidth': next[input.name] = Number(input.value); break;
      case 'theme': case 'appearance': case 'imageDir': next[input.name] = input.value; break;
      case 'autosave': case 'spellcheck': case 'focus': case 'typewriter': next[input.name] = input.checked; break;
      default: return;
    }
    pending = next;
    void save();
  }

  form.addEventListener('input', (event) => { if (event.target !== field('imageDir')) update(event); });
  field('imageDir').onchange = update;
  document.getElementById('prefs-css')!.onclick = () => void Host.editCustomCSS().catch(report);

  return {
    open() {
      fill();
      dialog.showModal();
      void Host.language().then((choice) => { language.value = choice; }, report);
    },
    /** The settings changed, here or in another window. */
    refresh() { if (dialog.open && !saving) fill(); },
    refreshLocale() {
      translateLabels(dialog);
      if (dialog.open) fill();
    },
  };
}
