import { search } from '@codemirror/search';
import { type ChangeSpec, EditorState, Text } from '@codemirror/state';

export { closeSearchPanel, findNext, findPrevious, gotoLine, openSearchPanel, selectNextOccurrence, selectSelectionMatches } from '@codemirror/search';
// Search expands \n to LF, which is a literal character with a CR or CRLF separator.
const replacementLines = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.isUserEvent('input.replace') || tr.startState.lineBreak === '\n') return tr;
  const changes: ChangeSpec[] = [];
  tr.changes.iterChanges((from, to, _a, _b, insert) => {
    const text = insert.toString();
    changes.push({ from, to, insert: text.includes('\n') ? Text.of(text.split('\n')) : insert });
  });
  return { ...tr, changes };
});

export const findPanel = [search({ top: true }), replacementLines];
