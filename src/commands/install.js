import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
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
export async function installProject(directory, { dryRun = false, ignoreScripts = false } = {}) {
  const project = await loadProject(directory);
  const plans = installPlan(project);
  if (ignoreScripts) for (const plan of plans) {
    if (plan.windowsCommand) plan.args[3] += ' --ignore-scripts';
    else plan.args.push(plan.manager === 'npm' ? '--ignore-scripts' : '--config.scripts={}');
  }
  if (!dryRun) for (const plan of plans) {
    await new Promise((accept, reject) => {
      const child = spawn(plan.command, plan.args, { cwd: plan.cwd, stdio: 'inherit', shell: false });
      child.once('error', reject);
      child.once('exit', (code, signal) => code === 0 ? accept() : reject(new Error(`${plan.manager} falló: ${signal ?? code}`)));
    });
  }
  return { dryRun, plans };
}
