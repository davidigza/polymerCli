import { spawn } from 'node:child_process';
import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { loadProject } from '../project.js';
const require = createRequire(import.meta.url);
export function installPlan(project) {
  const plans = [];
  if (project.bower) plans.push({ manager: 'bower', command: process.execPath, args: [require.resolve('bower/bin/bower'), 'install'], cwd: project.root });
  if (project.manifest) {
    const npmCli = process.env.npm_execpath;
    if (npmCli && /npm(?:-cli)?\.js$/.test(npmCli)) plans.push({ manager: 'npm', command: process.execPath, args: [npmCli, 'install'], cwd: project.root });
    else if (process.platform === 'win32') plans.push({ manager: 'npm', command: process.env.ComSpec ?? 'cmd.exe', args: ['/d','/s','/c','npm install'], cwd: project.root, windowsCommand: true });
    else plans.push({ manager: 'npm', command: 'npm', args: ['install'], cwd: project.root });
  }
  if (!plans.length) throw new Error('No se encontró bower.json ni package.json');
  return plans;
}
function mergeVariant(base, patch) {
  if (!base || !patch || typeof base !== 'object' || typeof patch !== 'object' || Array.isArray(base) || Array.isArray(patch)) return patch;
  return {
    ...base,
    ...Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, mergeVariant(Object.hasOwn(base, key) ? base[key] : undefined, value)])),
  };
}
async function installVariant(root, plan, manifest, { offline, ignoreScripts }) {
  const target = resolve(root, plan.directory);
  const existing = await lstat(target).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing && !existing.isDirectory()) throw new Error(`Directorio de variante inválido: ${plan.directory}`);
  const scratch = await mkdtemp(resolve(root, '.polymer-modern-bower-'));
  try {
    const bowerConfig = require('bower/lib/config');
    const Project = require('bower/lib/core/Project');
    const config = bowerConfig({ cwd: root, directory: plan.directory, offline, save: false, ...(ignoreScripts ? { scripts: {} } : {}) });
    const variant = new Project(config);
    variant._json = manifest;
    variant._jsonFile = resolve(scratch, 'bower.json');
    await variant.install([], { offline, save: false }, config);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
export async function installProject(directory, { dryRun = false, ignoreScripts = false, offline = false, variants = false } = {}) {
  const project = await loadProject(directory);
  const plans = installPlan(project);
  if (offline) for (const plan of plans) {
    if (plan.windowsCommand) plan.args[3] += ' --offline';
    else plan.args.push('--offline');
  }
  if (ignoreScripts) for (const plan of plans) {
    if (plan.windowsCommand) plan.args[3] += ' --ignore-scripts';
    else plan.args.push(plan.manager === 'npm' ? '--ignore-scripts' : '--config.scripts={}');
  }
  const variantInstalls = [];
  if (variants && project.bower) {
    const { variants: patches = {}, ...manifest } = project.bower;
    if (!patches || typeof patches !== 'object' || Array.isArray(patches)) throw new Error('bower.json variants debe ser un objeto');
    for (const [name, patch] of Object.entries(patches)) {
      if (!/^[a-z0-9_-]+$/i.test(name) || !patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error(`Variante Bower inválida: ${name}`);
      const plan = { manager: 'bower', variant: name, directory: `bower_components-${name}`, cwd: project.root };
      variantInstalls.push([plan, mergeVariant(manifest, patch)]);
    }
  }
  if (!dryRun) for (const plan of plans) {
    await new Promise((accept, reject) => {
      const child = spawn(plan.command, plan.args, { cwd: plan.cwd, stdio: 'inherit', shell: false });
      child.once('error', reject);
      child.once('exit', (code, signal) => code === 0 ? accept() : reject(new Error(`${plan.manager} falló: ${signal ?? code}`)));
    });
  }
  if (!dryRun) for (const [plan, manifest] of variantInstalls) await installVariant(project.root, plan, manifest, { offline, ignoreScripts });
  return { dryRun, plans: [...plans, ...variantInstalls.map(([plan]) => plan)] };
}
