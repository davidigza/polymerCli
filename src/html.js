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
export function cssUrls(css) {
  return [...css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]*))\s*\)|@import\s+["']([^"']+)["']/gi)].map((m) => m[1] ?? m[2] ?? m[3] ?? m[4]).filter((v) => v && !externalUrl(v));
}
