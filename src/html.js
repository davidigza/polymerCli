import { parse, parseFragment, serialize } from 'parse5';
export { parse, parseFragment, serialize };
export function* walk(node, inert = false) {
  yield { node, inert };
  for (const child of node.childNodes ?? []) yield* walk(child, inert);
  if (node.content) yield* walk(node.content, true);
}
export const attr = (node, name) => node.attrs?.find((a) => a.name === name)?.value;
export function setAttr(node, name, value) {
  const a = node.attrs?.find((a) => a.name === name);
  if (a) a.value = value;
  else (node.attrs ??= []).push({ name, value });
}
export const text = (node) => (node.childNodes ?? []).filter((n) => n.nodeName === '#text').map((n) => n.value).join('');
export function setText(node, value) { node.childNodes = [{ nodeName: '#text', value, parentNode: node }]; }
export function replaceNode(node, replacements) {
  const parent = node.parentNode;
  const index = parent.childNodes.indexOf(node);
  parent.childNodes.splice(index, 1, ...replacements);
  for (const replacement of replacements) replacement.parentNode = parent;
}
export const isImport = (node) => node.tagName === 'link' && (attr(node, 'rel') ?? '').toLowerCase().split(/\s+/).includes('import');
export const isScript = (node) => node.tagName === 'script' && /^(?:|module|(?:application|text)\/(?:javascript|ecmascript))$/i.test(attr(node, 'type') ?? '');
export const externalUrl = (url) => /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(url) || /\[\[|\{\{/.test(url);
export function references(node) {
  const result = [];
  for (const key of ['src', 'href', 'poster', 'action', 'assetpath']) {
    const value = attr(node, key);
    if (value && !externalUrl(value) && node.tagName !== 'base' && !(key === 'href' && node.tagName === 'a')) result.push({ key, value });
  }
  return result;
}
export function* cssUrlMatches(css) {
  const tokens = /\/\*[\s\S]*?\*\/|\burl\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\s)]*))\s*\)|@import\s+(?:"([^"]+)"|'([^']+)')|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gi;
  for (const match of css.matchAll(tokens)) {
    const url = match[1] ?? match[2] ?? match[3];
    const imported = match[4] ?? match[5];
    if (url || imported) yield { value: url ?? imported, index: match.index, length: match[0].length, imported: Boolean(imported) };
  }
}

export function cssUrls(css) {
  return [...cssUrlMatches(css)].map(({ value }) => value).filter((value) => !externalUrl(value));
}
