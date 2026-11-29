import { readFile } from 'node:fs/promises';
import { dirname, relative, resolve, extname } from 'node:path';
import { parse as parseJs } from '@babel/parser';
import { parse, walk, attr, text, isImport, isScript, references, externalUrl, cssUrls } from './html.js';
import { inside, safeFile, slash } from './project.js';

export function resolveReference(project, from, value) {
  if (externalUrl(value)) return null;
  const url = new URL(value, `http://polymer.local/${slash(from)}`);
  let path = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  const self = `components/${project.name}/`;
  if (path.startsWith(self)) path = path.slice(self.length);
  else if (path.startsWith('components/')) path = `${project.componentDir}/${path.slice(11)}`;
  else if (value.startsWith('../') && !inside(project.root, resolve(project.root, dirname(from), value.split(/[?#]/)[0]))) {
    path = `${project.componentDir}/${path}`;
  }
  const full = resolve(project.root, path);
  if (!inside(project.root, full)) throw new Error(`Referencia fuera del proyecto: ${value}`);
  return { path: slash(relative(project.root, full)), suffix: url.search + url.hash };
}

export async function analyzeProject(project, entries = project.entries) {
  const files = new Map();
  const errors = [];
  const warnings = [];
  const elements = [];
  const queue = [...entries.map((path) => ({ path, from: null }))];
  while (queue.length) {
    const { path, from } = queue.shift();
    if (files.has(path)) continue;
    const file = { path, references: [], kind: extname(path).slice(1) };
    files.set(path, file);
    let source;
    try {
      const full = await safeFile(project.root, path);
      file.bytes = await readFile(full);
      if (!['html', 'htm', 'js', 'mjs', 'css', 'svg'].includes(file.kind)) continue;
      source = file.bytes.toString('utf8');
    } catch (error) { errors.push({ file: path, from, message: error.message }); continue; }
    function enqueue(value, kind, location = path) {
      try {
        const ref = resolveReference(project, location, value);
        if (!ref) return;
        file.references.push({ ...ref, kind, original: value });
        queue.push({ path: ref.path, from: path });
      } catch (error) { errors.push({ file: path, message: error.message }); }
    }
    function javascript(code, module, label) {
      try {
        const ast = parseJs(code, { sourceType: module === null ? 'unambiguous' : module ? 'module' : 'script', allowReturnOutsideFunction: false });
        const visit = (node) => {
          if (!node || typeof node !== 'object') return;
          if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type) && node.source) {
            const value = node.source.value;
            if (value.startsWith('.') || value.startsWith('/')) enqueue(value, 'module');
            else warnings.push({ file: path, message: `Módulo npm resuelto por Rolldown/Vite durante build/serve: ${value}` });
          }
          if (node.type === 'CallExpression' && node.callee?.name === 'Polymer' && node.arguments[0]?.type === 'ObjectExpression') {
            const property = node.arguments[0].properties.find((p) => (p.key?.name ?? p.key?.value) === 'is');
            elements.push({ file: path, name: property?.value?.value ?? null });
          }
          for (const value of Object.values(node)) if (Array.isArray(value)) value.forEach(visit); else if (value && typeof value === 'object') visit(value);
        };
        visit(ast.program);
        return ast.program.sourceType === 'module';
      } catch (error) { errors.push({ file: label, message: error.message }); }
    }
    if (file.kind === 'html' || file.kind === 'htm') {
      const parseErrors = [];
      const document = parse(source, { sourceCodeLocationInfo: true, onParseError: (e) => parseErrors.push(e) });
      file.document = document;
      const base = [...walk(document)].find(({ node }) => node.tagName === 'base');
      if (base && attr(base.node, 'href') && attr(base.node, 'href') !== '/') {
        errors.push({ file: path, message: 'base href distinto de / requiere una adaptación explícita; no se reescribirá silenciosamente.' });
      }
      for (const error of parseErrors.filter((e) => e.code !== 'missing-doctype')) warnings.push({ file: path, message: `HTML: ${error.code} (${error.startLine}:${error.startCol})` });
      for (const { node, inert } of walk(document)) {
        for (const ref of references(node)) enqueue(ref.value, isImport(node) && !inert ? 'html-import' : 'asset');
        if (node.tagName === 'style') for (const url of cssUrls(text(node))) enqueue(url, 'asset');
        if (attr(node, 'style')) for (const url of cssUrls(attr(node, 'style'))) enqueue(url, 'asset');
        if (isScript(node) && !inert && !attr(node, 'src')) javascript(text(node), attr(node, 'type') === 'module', `${path}:${node.sourceCodeLocation?.startLine ?? 0}`);
      }
    } else if (file.kind === 'css') {
      for (const url of cssUrls(source)) enqueue(url, 'asset');
    } else if (file.kind === 'js' || file.kind === 'mjs') {
      file.module = javascript(source, file.kind === 'mjs' ? true : null, path);
    }
  }
  return { files, errors, warnings, elements };
}
export function graphReport(project, graph) {
  return { root: project.root, entrypoint: project.entrypoint, elements: graph.elements, errors: graph.errors, warnings: graph.warnings,
    files: [...graph.files.values()].map(({ path, kind, references }) => ({ path, kind, references })),
    limitations: ['Análisis estático: las URLs calculadas, las peticiones de red y las dependencias cargadas dinámicamente requieren sources/extraDependencies o pruebas de navegador.', 'No sustituye todas las reglas semánticas de polymer-linter.'] };
}
