import { search } from '@codemirror/search';

export { closeSearchPanel, findNext, findPrevious, gotoLine, openSearchPanel, selectNextOccurrence, selectSelectionMatches } from '@codemirror/search';
export const findPanel = search({ top: true });
