import { readFile, realpath, stat } from 'node:fs/promises';
import { resolve, relative, isAbsolute, sep } from 'node:path';

export async function readJson(file, fallback = null) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw new Error(`No se puede leer ${file}: ${error.message}`);
  }
}
export function inside(root, path) {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}
export function projectPath(root, path) {
  const result = resolve(root, path);
  if (!inside(root, result)) throw new Error(`Ruta fuera del proyecto: ${path}`);
  return result;
}
export async function safeFile(root, file) {
  const path = projectPath(root, file);
  const actual = await realpath(path);
  if (!inside(await realpath(root), actual)) throw new Error(`Enlace fuera del proyecto: ${file}`);
  if (!(await stat(actual)).isFile()) throw new Error(`No es un archivo: ${file}`);
  return actual;
}
export const slash = (path) => path.split(sep).join('/');
export async function loadProject(directory) {
  const root = await realpath(resolve(directory));
  const [config, manifest, bower, bowerrc] = await Promise.all([
    readJson(resolve(root, 'polymer.json'), {}), readJson(resolve(root, 'package.json')),
    readJson(resolve(root, 'bower.json')), readJson(resolve(root, '.bowerrc'), {}),
  ]);
  for (const [name, value] of Object.entries({ 'polymer.json': config, 'package.json': manifest, 'bower.json': bower, '.bowerrc': bowerrc })) {
    if (value !== null && (typeof value !== 'object' || Array.isArray(value))) throw new Error(`${name} debe contener un objeto JSON`);
  }
  if (!config) throw new Error('polymer.json debe contener un objeto JSON');
  for (const key of ['fragments', 'sources', 'extraDependencies', 'builds']) {
    if (config[key] !== undefined && !Array.isArray(config[key])) throw new Error(`${key} debe ser un array`);
  }
  for (const key of ['entrypoint', 'shell', 'componentDir']) {
    if (config[key] !== undefined && typeof config[key] !== 'string') throw new Error(`${key} debe ser una cadena`);
  }
  for (const key of ['fragments', 'sources', 'extraDependencies']) {
    if (config[key]?.some((item) => typeof item !== 'string')) throw new Error(`${key} debe contener rutas de texto`);
  }
  const componentDir = config.componentDir ?? bowerrc?.directory ?? (bower ? 'bower_components' : 'node_modules');
  if (typeof componentDir !== 'string' || !componentDir) throw new Error('componentDir debe ser una ruta');
  projectPath(root, componentDir);
  const name = bower?.name ?? manifest?.name ?? 'project';
  if (typeof name !== 'string' || !/^(?:@[\w.-]+\/)?[\w.-]+$/.test(name)) throw new Error('Nombre de proyecto inválido');
  const entrypoint = config.entrypoint ?? 'index.html';
  const entries = [...new Set([entrypoint, config.shell, ...(config.fragments ?? [])].filter(Boolean))];
  for (const entry of entries) projectPath(root, entry);
  return { root, config, manifest, bower, name, componentDir, entrypoint, entries, legacy: !!bower && config.npm !== true };
}
export async function projectSources(project, patterns = project.config.sources ?? ['*.html', '*.js', 'src/**/*', 'test/**/*'], includeEntries = true) {
  const { glob } = await import('node:fs/promises');
  const excludes = ['**/node_modules/**', '**/bower_components/**', '**/.git/**', 'build/**', '.polymer-modern*/**', ...patterns.filter((p) => p.startsWith('!')).map((p) => p.slice(1))];
  const result = new Set(includeEntries ? project.entries : []);
  for (const pattern of patterns.filter((p) => !p.startsWith('!'))) {
    projectPath(project.root, pattern);
    for await (const file of glob(pattern, { cwd: project.root, exclude: excludes })) if ((await stat(resolve(project.root, file))).isFile()) result.add(slash(file));
  }
  return [...result];
}
