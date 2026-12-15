import { tagHighlighter, tags as t } from '@lezer/highlight';

// A shared palette for source editors, Markdown code fences, and Gallery excerpts.
const colors = [
  { tag: [t.keyword, t.operatorKeyword, t.modifier], class: 'wb-code-keyword' },
  { tag: [t.controlKeyword, t.moduleKeyword], class: 'wb-code-control' },
  { tag: [t.string, t.character, t.regexp, t.special(t.string), t.url], class: 'wb-code-string' },
  { tag: [t.number, t.bool, t.null, t.atom, t.unit, t.color], class: 'wb-code-literal' },
  { tag: [t.typeName, t.className, t.namespace, t.tagName, t.standard(t.typeName)], class: 'wb-code-type' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.function(t.variableName)), t.definition(t.function(t.propertyName)), t.macroName], class: 'wb-code-function' },
  { tag: [t.propertyName, t.attributeName, t.labelName], class: 'wb-code-property' },
  { tag: t.variableName, class: 'wb-code-variable' },
  { tag: [t.definition(t.variableName), t.local(t.variableName), t.special(t.variableName), t.standard(t.variableName), t.self], class: 'wb-code-binding' },
  { tag: [t.escape, t.operator, t.annotation, t.meta, t.processingInstruction], class: 'wb-code-operator' },
  { tag: [t.punctuation, t.bracket, t.separator, t.derefOperator], class: 'wb-code-punctuation' },
  { tag: t.comment, class: 'wb-code-comment' },
  { tag: t.inserted, class: 'wb-code-added' },
  { tag: t.deleted, class: 'wb-code-removed' },
];

export const codeColors = tagHighlighter(colors);
export const scopedCodeColors = (scope: NonNullable<typeof codeColors.scope>) => tagHighlighter(colors, { scope });
