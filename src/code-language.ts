import { defineLanguageFacet, Language, LanguageDescription, ParseContext } from '@codemirror/language';

let catalog: readonly LanguageDescription[] | undefined;
let loading: Promise<readonly LanguageDescription[]> | undefined;
const load = () => loading ??= import('@codemirror/language-data').then(({ languages }) => catalog = languages);
const match = (languages: readonly LanguageDescription[], info: string) => LanguageDescription.matchLanguageName(languages, info, true);

let pending: Language | undefined;

const script = (name: string, alias: string[], config?: { jsx?: boolean; typescript?: boolean }) =>
  LanguageDescription.of({ name, alias, load: () => import('@codemirror/lang-javascript').then(({ javascript }) => javascript(config)) });
let scripts: readonly LanguageDescription[] | undefined;
// These fences can load the script parser without opening the full language catalog.
const scriptLanguage = (info: string) => LanguageDescription.matchLanguageName(scripts ??= [
  script('JavaScript', ['ecmascript', 'js', 'node']),
  script('TypeScript', ['ts'], { typescript: true }),
  script('JSX', [], { jsx: true }),
  script('TSX', [], { jsx: true, typescript: true }),
], info, false);

export function editorCodeLanguage(info: string, watch: (load: Promise<unknown>) => void) {
  const description = scriptLanguage(info) ?? (catalog && match(catalog, info));
  if (description) {
    if (!description.support) watch(description.load());
    return description;
  }
  if (catalog) return null;
  // CodeMirror reparses the skipped code when the catalog is ready, then loads its language normally.
  const catalogReady = load();
  watch(catalogReady);
  return pending ??= new Language(defineLanguageFacet(), ParseContext.getSkippingParser(catalogReady));
}

export async function loadCodeLanguage(info: string) {
  const description = scriptLanguage(info) ?? match(catalog ?? await load(), info);
  return description?.load();
}
