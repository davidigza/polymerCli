import { Worker } from 'node:worker_threads';
import { readFile, writeFile } from 'node:fs/promises';
import { loadProject, projectSources, safeFile } from '../project.js';
async function worker(data) {
  return new Promise((accept, reject) => {
    const thread = new Worker(new URL('../runtime/semantic-worker.js', import.meta.url), { workerData: data, execArgv: process.execArgv.filter((arg) => !arg.startsWith('--input-type')), resourceLimits: { maxOldGenerationSizeMb: 512 } });
    let completed = false;
    const timer = setTimeout(() => { thread.terminate(); reject(new Error('El motor semántico de Polymer superó 60 segundos')); },60000);
    thread.once('message', (message) => { completed = true; clearTimeout(timer); thread.terminate(); message.error ? reject(new Error(message.error)) : accept(message); });
    thread.once('error', (error) => { clearTimeout(timer); reject(error); });
    thread.once('exit', (code) => { if (!completed) { clearTimeout(timer); reject(new Error(`El motor semántico terminó sin resultado (${code})`)); } });
  });
}
export async function semanticAnalysis(directory, { mode = 'analyze', input, rules, fix = false, edits = [] } = {}) {
  const project = await loadProject(directory);
  const files = await projectSources(project, input ?? project.config.sources ?? ['*.html','*.js','src/**/*'], !input);
  let result = await worker({ root: project.root, componentDir: project.componentDir, config: project.config, files, mode, rules, fix, edits });
  const changed = [];
  for (const change of result.changed) {
    const file = await safeFile(project.root, change.file);
    if (await readFile(file,'utf8') !== change.original) throw new Error(`El archivo cambió durante el análisis: ${change.file}`);
    await writeFile(file, change.contents); changed.push(change.file);
  }
  const incompatibleEdits = result.incompatibleEdits;
  if (changed.length) result = await worker({ root: project.root, componentDir: project.componentDir, config: project.config, files, mode, rules, fix: false });
  return { ...result, changed, incompatibleEdits };
}
