import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import footnote from 'markdown-it-footnote';
import { renderMath } from './render';
import { documentMarkers, mathPlugin } from './syntax';
import { resolveSrc } from './util';

const md = new MarkdownIt({ html: true, linkify: true }).use(mathPlugin).use(footnote).use(documentMarkers);

/**
 * Makes DOM of HTML that came from a document. The page can call Go, so
 * nothing of a document reaches innerHTML any other way.
 */
export function toFragment(html: string, dir?: string): DocumentFragment {
  const frag = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select'],
    // A document's ids and names get a prefix: one called "toast" must not be what the app finds by that id.
    SANITIZE_NAMED_PROPS: true,
  });
  // Links within the document, such as a footnote's, follow their targets' new ids.
  for (const a of frag.querySelectorAll('a[href^="#"]')) {
    const target = a.getAttribute('href')!.slice(1);
    if (target) a.setAttribute('href', '#user-content-' + target);
  }
  for (const img of frag.querySelectorAll('img')) img.setAttribute('src', resolveSrc(img.getAttribute('src') ?? '', dir));
  for (const el of frag.querySelectorAll<HTMLElement>('.math-inline, .math-block')) renderMath(el, el.textContent ?? '', el.className === 'math-block');
  return frag;
}

export const renderBlock = (text: string, dir?: string) => toFragment(md.render(text), dir);
export const renderInline = (text: string) => toFragment(md.renderInline(text));
