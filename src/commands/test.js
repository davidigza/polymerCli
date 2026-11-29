import { mkdtemp, writeFile, rm, glob } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProject, safeFile, slash } from '../project.js';
const vitestEntry = fileURLToPath(import.meta.resolve('vitest'));
const cliRoot = fileURLToPath(new URL('../..', import.meta.url));
export async function testProject(directory, { browser = false, watch = false, html, configFile } = {}) {
  const project = await loadProject(directory);
  const htmlFiles = [];
  const patterns = html ? [html] : (project.config.test?.html ?? ['test/**/*_test.html']);
  if (!Array.isArray(patterns) || patterns.some((p) => typeof p !== 'string')) throw new Error('test.html debe ser un array de patrones');
  for (const pattern of patterns) {
    for await (const file of glob(pattern, { cwd: project.root, exclude: ['**/node_modules/**', '**/bower_components/**', 'build/**'] })) {
      await safeFile(project.root, file);
      if (!file.endsWith('.html')) throw new Error('Las suites HTML deben terminar en .html');
      htmlFiles.push(slash(file));
    }
  }
  let temp, vitest, retained = false;
  const generated = [];
  try {
    if (htmlFiles.length) {
      temp = await mkdtemp(resolve(project.root, '.polymer-modern-tests-'));
      const driver = fileURLToPath(new URL('../runtime/legacy-tests.js', import.meta.url));
      const source = `import { test } from ${JSON.stringify(vitestEntry)};\nimport {runHtmlSuite} from ${JSON.stringify(driver)};\n` + [...new Set(htmlFiles)].map((file) => `test(${JSON.stringify(file)},async()=>{await runHtmlSuite(${JSON.stringify(project.root)},${JSON.stringify(file)});},60000);`).join('\n');
      const file = resolve(temp, 'html-compat.test.js');
      await writeFile(file, source); generated.push(slash(file));
    }
    const { startVitest } = await import('vitest/node');
    const { polymerPlugin } = await import('./serve.js');
    const config = {
      root: project.root,
      configFile: configFile ? resolve(project.root, configFile) : false,
      plugins: [polymerPlugin(project, { testing: true })],
      resolve: { alias: ['vitest','vitest/internal/browser','vitest/internal/traces','vitest/browser','expect-type','magic-string','chai','vite/module-runner'].map((id) => ({ find: new RegExp('^' + id + '$'), replacement: fileURLToPath(import.meta.resolve(id)) })) },
      server: { fs: { allow: [project.root, cliRoot] } },
    };
    const nodeProject = { extends: true, test: { name: 'polymer-html', root: project.root, include: generated, environment: 'node', testTimeout: 60000, browser: { enabled: false } } };
    const native = { extends: true, test: {
      name: 'vitest', root: project.root,
      ...(!configFile ? { include: ['test/**/*.{test,spec}.{js,mjs,ts}', 'src/**/*.{test,spec}.{js,mjs,ts}'] } : {}),
      exclude: ['**/node_modules/**','**/bower_components/**','**/.polymer-modern-tests-*/**'],
    } };
    if (browser) {
      const { playwright } = await import('@vitest/browser-playwright');
      if (!['chromium','firefox','webkit'].includes(browser)) throw new Error('Navegador inválido');
      native.test.browser = { enabled: true, provider: playwright(), headless: !watch, instances: [{ browser }] };
    }
    vitest = await startVitest('test', [], {
      root: project.root, config: configFile ? resolve(project.root, configFile) : false,
      watch, run: !watch, passWithNoTests: false,
      projects: [...(generated.length ? [nodeProject] : []), native],
    }, config);
    if (!vitest) throw new Error('Vitest no pudo iniciarse');
    if (watch) {
      retained = true;
      return { vitest, close: async () => { await vitest.close(); if (temp) await rm(temp, { recursive: true, force: true }); } };
    }
    return { failed: vitest.state.getTestModules().length === 0 || vitest.state.getCountOfFailedTests() > 0 || vitest.state.getUnhandledErrors().length > 0 || vitest.state.getTestModules().some((module) => module.state() === 'failed'), htmlSuites: htmlFiles.length };
  } finally {
    if (!retained) { await vitest?.close(); if (temp) await rm(temp, { recursive: true, force: true }); }
  }
}
