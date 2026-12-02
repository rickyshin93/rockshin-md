import { locale } from 'mygo-runtime';
import { type Messages, messages } from './locales';

type StaticMessage = { [K in keyof Messages]: Parameters<Messages[K]> extends [] ? K : never }[keyof Messages];
const attributes = Object.entries({ 'data-i18n-title': 'title', 'data-i18n-label': 'aria-label', 'data-i18n-placeholder': 'placeholder' });
const labels = (root: ParentNode) => root.querySelectorAll<HTMLElement>('[data-i18n], [data-i18n-title], [data-i18n-label], [data-i18n-placeholder]');
const shell = labels(document);

function translate(elements: Iterable<HTMLElement>) {
  for (const el of elements) {
    const key = el.dataset.i18n as StaticMessage | undefined;
    if (key) {
      const text = messages[key]();
      if (el.textContent !== text) el.textContent = text;
    }
    for (const [source, target] of attributes) {
      const name = el.getAttribute(source) as StaticMessage | null;
      if (!name) continue;
      const shortcut = target === 'title' && el.dataset.i18nShortcut;
      const value = messages[name]() + (shortcut ? ` ${shortcut}` : '');
      if (el.getAttribute(target) !== value) el.setAttribute(target, value);
    }
  }
}

export const translateLabels = (root: ParentNode) => translate(labels(root));

export function translateShell() {
  document.documentElement.lang = locale();
  translate(shell);
}
