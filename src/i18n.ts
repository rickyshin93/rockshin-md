import { locale } from 'mygo-runtime';
import { type Messages, messages } from './locales';

type StaticMessage = { [K in keyof Messages]: Parameters<Messages[K]> extends [] ? K : never }[keyof Messages];
const attributes = { 'data-i18n-title': 'title', 'data-i18n-label': 'aria-label', 'data-i18n-placeholder': 'placeholder' };
const shell = [...document.querySelectorAll<HTMLElement>('[data-i18n], [data-i18n-title], [data-i18n-label], [data-i18n-placeholder]')];

export function translateShell() {
  document.documentElement.lang = locale();
  for (const el of shell) {
    const key = el.dataset.i18n as StaticMessage | undefined;
    if (key) el.textContent = messages[key]();
    for (const [source, target] of Object.entries(attributes)) {
      const name = el.getAttribute(source) as StaticMessage | null;
      if (!name) continue;
      const shortcut = target === 'title' && el.dataset.i18nShortcut;
      el.setAttribute(target, messages[name]() + (shortcut ? ` ${shortcut}` : ''));
    }
  }
}
