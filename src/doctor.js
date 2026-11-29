import { resolve } from 'node:path';
import { readJson, loadProject } from './project.js';
export async function inspectProject(directory, nodeVersion = process.versions.node) {
  const root = resolve(directory);
  const [config, manifest, bower] = await Promise.all([
    readJson(resolve(root, 'polymer.json')), readJson(resolve(root, 'package.json')), readJson(resolve(root, 'bower.json')),
  ]);
  if (config !== null && (typeof config !== 'object' || Array.isArray(config))) throw new Error('polymer.json debe contener un objeto JSON');
  await loadProject(root);
  const checks = [
    { name: 'node', ok: Number(nodeVersion.split('.')[0]) >= 24, detail: nodeVersion },
    { name: 'polymer.json', ok: config !== null, detail: config === null ? 'No encontrado' : 'Encontrado' },
    { name: 'dependencies', ok: manifest !== null || bower !== null, detail: bower ? 'Bower (Polymer 1/2)' : manifest ? 'npm' : 'No se encontró bower.json ni package.json' },
  ];
  return { root, healthy: checks.every((check) => check.ok), checks, config,
    warnings: bower ? ['Polymer 1: se necesitan webcomponentsjs 0.7.x y las dependencias Bower instaladas; doctor no ejecuta la aplicación.'] : [],
    migration: { serve: 'implemented', build: 'implemented', init: 'polymer-1', lint: 'polymer-semantic', test: 'vitest-and-html-compat', analyze: 'polymer-semantic-and-graph', install: 'bower-and-npm' },
  };
}
