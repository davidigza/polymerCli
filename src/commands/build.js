import { readFile, writeFile, mkdir, mkdtemp, readdir, rename, rm, stat, glob, realpath } from 'node:fs/promises';
import { dirname, resolve, relative, extname, basename } from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { rolldown } from 'rolldown';
import { minify as minifyJs } from 'rolldown/utils';
import { loadProject, projectPath, inside, safeFile, slash } from '../project.js';
import { analyzeProject, resolveReference } from '../graph.js';
import { compileClassicScript } from '../runtime/javascript.js';
import { parse, parseFragment, serialize, walk, attr, setAttr, isImport, isScript, text, setText, references, replaceNode, externalUrl, cssUrlMatches } from '../html.js';

const marker = '.polymer-modern-build.json';
const presets = {
  'es6-unbundled': { bundle: false, js: { minify: true }, css: { minify: true }, html: { minify: true } },
  'es6-bundled': { bundle: true, js: { minify: true }, css: { minify: true }, html: { minify: true } },
  'es5-bundled': { bundle: true, js: { minify: true, compile: true }, css: { minify: true }, html: { minify: true } },
};
function buildOptions(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Cada build debe ser un objeto');
  const allowed = new Set(['name','preset','bundle','js','css','html','addServiceWorker','addPushManifest','insertPrefetchLinks','basePath','browserCapabilities']);
  for (const key of Object.keys(input)) if (!allowed.has(key)) throw new Error(`Opción de build no soportada: ${key}`);
  if (input.preset && !presets[input.preset]) throw new Error(`Preset desconocido: ${input.preset}`);
  const base = presets[input.preset] ?? {};
  const result = { name: input.name ?? input.preset ?? 'default', ...base, ...input };
  if (!/^[\w-]+$/.test(result.name)) throw new Error('Nombre de build inválido');
  for (const type of ['js','html','css']) {
    if (input[type] !== undefined && (!input[type] || typeof input[type] !== 'object' || Array.isArray(input[type]))) throw new Error(`${type} debe ser un objeto`);
    result[type] = { ...base[type], ...input[type] };
    for (const key of Object.keys(result[type])) {
      if (!(key === 'minify' || type === 'js' && key === 'compile')) throw new Error(`Opción de build no soportada: ${type}.${key}`);
      if (typeof result[type][key] !== 'boolean') throw new Error(`${type}.${key} debe ser booleano`);
    }
  }
  for (const key of ['bundle','addServiceWorker','addPushManifest','insertPrefetchLinks']) {
    if (result[key] !== undefined && typeof result[key] !== 'boolean') throw new Error(`${key} debe ser booleano; las estrategias personalizadas requieren adaptación`);
  }
  return result;
}
async function classic(code, file, options) {
  if (options.js.compile) code = await compileClassicScript(code, file);
  if (options.js.minify) {
    const result = await minifyJs(file, code, { module: false, compress: false, mangle: { toplevel: false, keepNames: true }, codegen: { legalComments: 'inline' } });
    if (result.errors.length) throw new Error(`Rolldown: ${file}: ${result.errors.map((e) => e.message).join(', ')}`);
    code = result.code;
  }
  return code.replace(/<\/script/gi, '<\\/script');
}
function relocated(project, from, target, value) {
  if (externalUrl(value)) return value;
  const ref = resolveReference(project, from, value);
  const path = slash(relative(dirname(target), ref.path));
  return (path || basename(ref.path)) + ref.suffix;
}
function rebaseCss(project, css, from, target) {
  return css.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]*))\s*\)|@import\s+["']([^"']+)["']/gi, (match, a,b,c,d) => {
    const value = a ?? b ?? c ?? d;
    if (!value || externalUrl(value)) return match;
    const output = relocated(project, from, target, value);
    return d !== undefined ? `@import "${output}"` : `url("${output}")`;
  });
}

async function outputAssetUrl(project, output, ref) {
  if (ref.path === '_polymer' || ref.path.startsWith('_polymer/')) throw new Error('La ruta _polymer está reservada para módulos generados');
  const bytes = await readFile(await safeFile(project.root, ref.path));
  const destination = projectPath(output, ref.path);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, bytes);
  const url = '../' + ref.path.split('/').map(encodeURIComponent).join('/') + ref.suffix;
  return `new URL(${JSON.stringify(url)}, import.meta.url).href`;
}

async function inlineStylesheet(project, file, output, minify) {
  const filename = await safeFile(project.root, file);
  let source;
  if (extname(file) === '.scss') {
    const require = createRequire(resolve(project.root, 'package.json'));
    const sassId = ['sass-embedded', 'sass'].find((name) => {
      try { return Boolean(require.resolve(name)); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; return false; }
    });
    if (!sassId) throw new Error(`${file}: instala sass o sass-embedded en el proyecto para compilar SCSS`);
    source = (await require(sassId).compileAsync(filename)).css;
  } else source = await readFile(filename, 'utf8');
  source = await minify(source, file);
  const chunks = [];
  let offset = 0;
  for (const { value, index, length, imported } of cssUrlMatches(source)) {
    if (imported || externalUrl(value) || value.startsWith('/')) continue;
    const ref = resolveReference(project, file, value);
    chunks.push(JSON.stringify(source.slice(offset, index) + 'url('));
    chunks.push(`JSON.stringify(${await outputAssetUrl(project, output, ref)})`);
    offset = index + length - 1;
  }
  chunks.push(JSON.stringify(source.slice(offset)));
  return { code: 'export default ' + chunks.join(' + ') + ';', moduleType: 'js' };
}

async function writeVariant(project, graph, output, options) {
  const counts = new Map();
  function reachable(path, seen) {
    if (seen.has(path)) return;
    seen.add(path);
    for (const ref of graph.files.get(path)?.references ?? []) if (ref.kind === 'html-import') reachable(ref.path, seen);
  }
  // Shared imports stay at their canonical URL so lazy fragments cannot register them twice.
  const mainImports = new Set(); reachable(project.entrypoint, mainImports);
  const roots = [...new Set([project.entrypoint, ...(project.config.fragments ?? []), ...(!mainImports.has(project.config.shell) && project.config.shell ? [project.config.shell] : [])])];
  for (const entry of roots) {
    const seen = new Set(); reachable(entry, seen);
    for (const path of seen) counts.set(path, (counts.get(path) ?? 0) + 1);
  }
  const modules = new Map();
  async function css(code, file) {
    if (!options.css.minify) return code;
    const { transform } = await import('lightningcss');
    return transform({ filename: file, code: Buffer.from(code), minify: true, errorRecovery: false }).code.toString();
  }
  async function html(path, target = path, seen = new Set([path])) {
    const file = graph.files.get(path);
    if (!file?.bytes) throw new Error(`Import no disponible: ${path}`);
    const document = parse(file.bytes.toString());
    for (const { node, inert } of [...walk(document)]) {
      if (isImport(node) && !inert && path !== project.entrypoint && options.bundle && attr(node, 'href') && !externalUrl(attr(node, 'href')) && attr(node, 'async') === undefined) {
        const ref = resolveReference(project, path, attr(node, 'href'));
        if (seen.has(ref.path)) { replaceNode(node, []); continue; }
        if (!roots.includes(ref.path) && (counts.get(ref.path) ?? 0) <= 1) {
          seen.add(ref.path);
          const imported = parse(await html(ref.path, target, seen));
          const root = imported.childNodes.find((n) => n.tagName === 'html');
          const children = root.childNodes.flatMap((n) => n.childNodes ?? []);
          const container = parseFragment('<div hidden data-polymer-modern-import></div>').childNodes[0];
          container.childNodes = children;
          for (const child of children) child.parentNode = container;
          replaceNode(node, [container]);
          continue;
        }
      }
      for (const ref of references(node)) {
        setAttr(node, ref.key, relocated(project, path, target, ref.value));
      }
      if (node.tagName === 'style') setText(node, await css(rebaseCss(project, text(node), path, target), path));
      if (attr(node, 'style')) setAttr(node, 'style', rebaseCss(project, attr(node, 'style'), path, target));
      if (node.tagName === 'dom-module' && attr(node, 'assetpath') === undefined && path !== target) {
        setAttr(node, 'assetpath', (slash(relative(dirname(target), dirname(path))) || '.') + '/');
      }
      if (isScript(node) && !inert) {
        if (attr(node, 'type') === 'module') {
          const src = attr(node, 'src');
          const id = src ? resolveReference(project, target, src).path : `${path}#inline-${modules.size}`;
          const name = `module-${createHash('sha256').update(id).digest('hex').slice(0,12)}`;
          if (!modules.has(id)) modules.set(id, { name, source: src ? null : text(node), importer: path });
          const mod = modules.get(id);
          setAttr(node, 'src', slash(relative(dirname(target), `_polymer/${mod.name}.js`)));
          setText(node, '');
        } else if (!attr(node, 'src')) setText(node, await classic(text(node), path, options));
      }
    }
    if (path === project.entrypoint && options.basePath !== undefined) {
      const base = [...walk(document)].find(({ node }) => node.tagName === 'base')?.node;
      const value = options.basePath === true ? `/${options.name}/` : options.basePath;
      if (typeof value !== 'string') throw new Error('basePath debe ser texto o true');
      if (base) setAttr(base, 'href', value);
      else {
        const head = [...walk(document)].find(({ node }) => node.tagName === 'head').node;
        const element = parseFragment('<base>').childNodes[0]; setAttr(element, 'href', value); head.childNodes.unshift(element);
      }
    }
    if (path === project.entrypoint && options.insertPrefetchLinks) {
      const head = [...walk(document)].find(({ node }) => node.tagName === 'head').node;
      for (const entry of project.entries.filter((p) => p !== path)) {
        const link = parseFragment('<link rel="prefetch">').childNodes[0];
        setAttr(link, 'href', relocated(project, path, target, entry.startsWith('/') ? entry : '/' + entry)); head.childNodes.push(link);
      }
    }
    let result = serialize(document);
    if (options.html.minify) {
      const { minify } = await import('html-minifier-terser');
      result = await minify(result, { removeComments: true, ignoreCustomComments: [/^!/, /@license/], collapseWhitespace: false, minifyJS: false, minifyCSS: false });
    }
    return result;
  }
  for (const file of graph.files.values()) {
    const target = projectPath(output, file.path);
    await mkdir(dirname(target), { recursive: true });
    let content = file.bytes;
    if (file.kind === 'html' || file.kind === 'htm') content = await html(file.path);
    else if (file.kind === 'js') {
      // ESM is handled by Rolldown below; classic scripts must retain global scope.
      const code = file.bytes.toString();
      if (!file.module) content = await classic(code, file.path, options);
    } else if (file.kind === 'css') content = await css(file.bytes.toString(), file.path);
    await writeFile(target, content);
  }
  if (modules.size) {
    if ([...graph.files.keys()].some((path) => path === '_polymer' || path.startsWith('_polymer/'))) throw new Error('La ruta _polymer está reservada para los módulos generados');
    const input = {};
    const inlineSheetPrefix = '\0polymer-style:';
    const assetUrlPrefix = '\0polymer-asset-url:';
    for (const [id, mod] of modules) input[mod.name] = mod.source === null ? resolve(project.root, id) : `\0polymer:${id}`;
    const bundle = await rolldown({ input, treeshake: false, plugins: [{
      name: 'polymer-inline-modules',
      resolveId(id, importer) {
        if (id.startsWith('\0polymer:')) return id;
        const inlineSheet = /\.(?:css|scss)\?inline$/.test(id);
        const assetUrl = /\?url(?:&no-inline)?$/.test(id);
        if (id.startsWith('.') && (inlineSheet || assetUrl) && importer) {
          const from = importer.startsWith('\0polymer:') ? modules.get(importer.slice(9)).importer : slash(relative(project.root, importer));
          const ref = resolveReference(project, from, id);
          return (inlineSheet ? inlineSheetPrefix : assetUrlPrefix) + ref.path;
        }
        if (importer?.startsWith('\0polymer:') && id.startsWith('.')) {
          const original = modules.get(importer.slice(9));
          return resolve(project.root, dirname(original.importer), id);
        }
      },
      async load(id) {
        if (id.startsWith(inlineSheetPrefix)) return inlineStylesheet(project, id.slice(inlineSheetPrefix.length), output, css);
        if (id.startsWith(assetUrlPrefix)) {
          const url = await outputAssetUrl(project, output, { path: id.slice(assetUrlPrefix.length), suffix: '' });
          return { code: `export default ${url};`, moduleType: 'js' };
        }
        if (id.startsWith('\0polymer:')) return modules.get(id.slice(9)).source;
      },
    }] });
    try { await bundle.write({ dir: resolve(output, '_polymer'), format: 'es', entryFileNames: '[name].js', chunkFileNames: '[name]-[hash].js', minify: options.js.minify, sourcemap: true }); }
    finally { await bundle.close(); }
  }
  if (options.addPushManifest) {
    const manifest = {};
    for (const entry of project.entries) manifest[entry] = Object.fromEntries((graph.files.get(entry)?.references ?? []).map((ref) => [ref.path, { type: ref.kind === 'html-import' ? 'document' : 'script', weight: 1 }]));
    await writeFile(resolve(output, 'push-manifest.json'), JSON.stringify(manifest, null, 2));
  }
  if (options.addServiceWorker) {
    const paths = [];
    for await (const path of glob('**/*', { cwd: output })) if ((await stat(resolve(output, path))).isFile()) paths.push(slash(path));
    const digest = createHash('sha256');
    for (const path of paths.sort()) digest.update(path).update(await readFile(resolve(output, path)));
    const cache = digest.digest('hex').slice(0,16);
    await writeFile(resolve(output, 'service-worker.js'), `const PREFIX='polymer-modern-'+self.registration.scope+'-',CACHE=PREFIX+${JSON.stringify(cache)},FILES=${JSON.stringify(paths)},ENTRY=new URL(${JSON.stringify(project.entrypoint)},self.registration.scope).href;\nself.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES))));\nself.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith(PREFIX)&&k!==CACHE).map(k=>caches.delete(k))))));\nself.addEventListener('fetch',e=>{if(e.request.method==='GET'&&new URL(e.request.url).origin===self.location.origin)e.respondWith(caches.match(e.request).then(r=>r||(e.request.mode==='navigate'?caches.match(ENTRY):undefined)).then(r=>r||fetch(e.request)));});\n`);
  }
  return { name: options.name, files: graph.files.size, modules: modules.size, options };
}
export async function buildProject(directory, overrides = {}) {
  const project = await loadProject(directory);
  const { outDir = 'build', autoBasePath, ...buildOverrides } = overrides;
  const target = projectPath(project.root, outDir);
  if (target === project.root || project.entries.some((entry) => inside(target, resolve(project.root, entry))) || inside(resolve(project.root, project.componentDir), target)) throw new Error('El directorio de salida se solapa con las fuentes');
  let ancestor = dirname(target);
  while (true) {
    try { const actual = await realpath(ancestor); if (!inside(project.root, actual)) throw new Error('La salida atraviesa un enlace fuera del proyecto'); break; }
    catch (error) { if (error.code !== 'ENOENT') throw error; ancestor = dirname(ancestor); }
  }
  let existing = false;
  try {
    const contents = await readdir(target); existing = true;
    if (contents.length && !contents.includes(marker)) throw new Error(`Salida existente sin marcador ${marker}; selecciona otro --out-dir para preservar sus archivos`);
    const metadata = contents.includes(marker) ? JSON.parse(await readFile(resolve(target, marker), 'utf8')) : null;
    if (metadata && metadata.root !== project.root) throw new Error('La salida pertenece a otro proyecto');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const configurations = Object.keys(buildOverrides).length ? [buildOverrides] : (project.config.builds?.length ? project.config.builds : [{}]);
  const builds = configurations.map((config) => buildOptions(autoBasePath ? { ...config, basePath: true } : config));
  if (new Set(builds.map((b) => b.name)).size !== builds.length) throw new Error('Los nombres de build deben ser únicos');
  const sources = [];
  const sourceWarnings = [];
  const patterns = [...(project.config.sources ?? []), ...(project.config.extraDependencies ?? [])];
  const excluded = patterns.filter((p) => p.startsWith('!')).map((p) => p.slice(1));
  for (const pattern of patterns) {
    projectPath(project.root, pattern.startsWith('!') ? pattern.slice(1) : pattern);
    if (pattern.startsWith('!')) continue;
    let found = false;
    for await (const file of glob(pattern, { cwd: project.root, exclude: [slash(relative(project.root, target)) + '/**', '.polymer-modern*/**', '**/.git/**', ...excluded] })) {
      if ((await stat(resolve(project.root, file))).isFile()) { sources.push(slash(file)); found = true; }
    }
    if (!found) sourceWarnings.push({ file: pattern, message: 'Patrón sin archivos' });
  }
  const graph = await analyzeProject(project, [...new Set([...project.entries, ...sources])]);
  graph.warnings.push(...sourceWarnings);
  if (graph.errors.length) throw new Error(graph.errors.map((e) => `${e.file}: ${e.message}`).join('\n'));
  await mkdir(dirname(target), { recursive: true });
  const stage = await mkdtemp(resolve(dirname(target), '.polymer-modern-build-'));
  const result = [];
  try {
    for (const options of builds) result.push(await writeVariant(project, graph, resolve(stage, options.name), options));
    await writeFile(resolve(stage, marker), JSON.stringify({ root: project.root, builds: result, version: 1 }, null, 2));
    await writeFile(resolve(stage, 'polymer.json'), JSON.stringify(project.config, null, 2));
    let backup;
    if (existing) { backup = stage + '-previous'; await rename(target, backup); }
    try { await rename(stage, target); } catch (error) { if (backup) await rename(backup, target); throw error; }
    if (backup) await rm(backup, { recursive: true, force: true });
    return { outDir: target, builds: result, warnings: graph.warnings };
  } catch (error) { await rm(stage, { recursive: true, force: true }); throw error; }
}
