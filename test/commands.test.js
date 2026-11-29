import { test, expect } from 'vitest';
import { mkdtemp, readFile, writeFile, cp, mkdir, symlink, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { initProject } from '../src/commands/init.js';
import { installProject } from '../src/commands/install.js';
import { buildProject } from '../src/commands/build.js';
import { serveProject } from '../src/commands/serve.js';
import { runHtmlSuite } from '../src/runtime/legacy-tests.js';
import { analyze } from '../src/commands/analyze.js';
import { inspectProject } from '../src/doctor.js';
const cli = resolve('src/cli.js');
const fixture = resolve('test/fixtures/polymer1');
async function temp(t) {
  const root = await mkdtemp(resolve(tmpdir(), 'polymer-commands-'));
  t.onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}
function run(args, options = {}) {
  return new Promise((accept, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { stdio: ['ignore','pipe','pipe'], timeout: 45000, ...options });
    let stdout = '', stderr = '';
    child.stdout.on('data', (v) => { stdout += v; }); child.stderr.on('data', (v) => { stderr += v; });
    child.once('error', reject); child.once('close', (status) => accept({ status, stdout, stderr }));
  });
}
test('genera app Polymer 1, sirve y construye sin package.json', async (t) => {
  const root = await temp(t);
  await initProject(root, { name: 'generated-app' });
  await cp(resolve(fixture, 'bower_components'), resolve(root, 'bower_components'), { recursive: true });
  expect((await inspectProject(root)).healthy).toBe(true);
  const plans = await installProject(root, { dryRun: true });
  expect(plans.plans[0].manager).toBe('bower');
  expect((await analyze(root, { lint: true })).errors).toEqual([]);
  expect((await buildProject(root)).builds).toHaveLength(1);
  expect((await runHtmlSuite(root, 'test/element_test.html')).passed).toBe(1);
  await expect(initProject(root, { name: 'generated-app' })).rejects.toThrow(/sobrescribirá/);
});

test('genera elemento Polymer 1 con rutas /components y build', async (t) => {
  const root = await temp(t);
  await initProject(root, { name: 'generated-element', type: 'element' });
  await cp(resolve(fixture, 'bower_components'), resolve(root, 'bower_components'), { recursive: true });
  expect((await runHtmlSuite(root, 'test/element_test.html')).passed).toBe(1);
  expect((await buildProject(root)).builds).toHaveLength(1);
});

test('CLI test ejecuta suites HTML con Vitest desde otro proyecto', async (t) => {
  const root = await temp(t); await cp(fixture, root, { recursive: true });
  const result = await run(['test','--root',root]);
  expect(result.stderr + result.stdout).not.toMatch(/Failed to load|Unhandled Error/);
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(result.stdout).toContain('passed');
});

test('CLI test propaga fallos y no considera exitosa una suite vacía', async (t) => {
  const root = await temp(t); await cp(fixture, root, { recursive: true });
  await writeFile(resolve(root,'test/legacy-app_test.html'), '<script src="../bower_components/web-component-tester/browser.js"></script><script>suite("broken",()=>test("fails",()=>assert.equal(1,2)));</script>');
  const result = await run(['test','--root',root]);
  expect(result.status, result.stderr + result.stdout).toBe(1);
  await writeFile(resolve(root,'test/legacy-app_test.html'), '<script src="../bower_components/web-component-tester/browser.js"></script>');
  await expect(runHtmlSuite(root, 'test/legacy-app_test.html')).rejects.toThrow(/ninguna prueba/);
});

test('rechaza flags ajenos y errores de configuración con código 1', async () => {
  expect((await run(['doctor','--port','1234'])).status).toBe(1);
  expect((await run(['build','--preset','unknown','--root',fixture])).status).toBe(1);
  expect((await run(['serve','--port','wrong'])).status).toBe(1);
});

test('Vite bloquea symlinks fuera del proyecto y respeta HEAD', async (t) => {
  const root = await temp(t); await cp(fixture, root, { recursive: true });
  const outside = await temp(t); await writeFile(resolve(outside, 'secret.txt'), 'private');
  await symlink(resolve(outside, 'secret.txt'), resolve(root, 'leak.txt'));
  const server = await serveProject(root, { port: 0 });
  try {
    const origin = server.resolvedUrls.local[0];
    expect((await fetch(new URL('leak.txt',origin))).status).toBe(403);
    const response = await fetch(origin, { method: 'HEAD' }); expect(response.status).toBe(200); expect(await response.text()).toBe('');
  } finally { await server.close(); }
});

test('un fallo de build preserva la última salida válida', async (t) => {
  const root = await temp(t); await cp(fixture, root, { recursive: true });
  await buildProject(root);
  const old = await readFile(resolve(root,'build/unbundled/index.html'),'utf8');
  await writeFile(resolve(root,'src/classic.js'), 'function broken(');
  await expect(buildProject(root)).rejects.toThrow(/classic.js/);
  expect(await readFile(resolve(root,'build/unbundled/index.html'),'utf8')).toBe(old);
});

test('CLI test ejecuta specs nuevas con Vitest Browser Mode y un iframe Polymer 1', async (t) => {
  const root = await temp(t); await cp(fixture, root, { recursive: true });
  // Keep this test focused on native specs; HTML compatibility is covered above.
  const config = JSON.parse(await readFile(resolve(root,'polymer.json'),'utf8'));
  config.test = { html: [] }; await writeFile(resolve(root,'polymer.json'),JSON.stringify(config));
  const helper = resolve('src/runtime/browser.js');
  await writeFile(resolve(root,'test/native.test.js'), `import {test,expect} from 'vitest';\nimport {createPolymerFrame} from ${JSON.stringify(helper)};\ntest('Polymer 1 browser mode',async()=>{const frame=await createPolymerFrame('/index.html');try{expect(frame.window.Polymer.version).toBe('1.11.3');expect(frame.document.querySelector('legacy-app').greeting).toBe('Hola Polymer 1');}finally{frame.close();}});`);
  const result = await run(['test','--root',root,'--browser','chromium']);
  expect(result.status,result.stderr + result.stdout).toBe(0);
  expect(result.stderr).not.toContain('Failed to resolve dependency');
});

test('WCT.loadSuites ejecuta índices y falla ante recursos ausentes', async (t) => {
  const root = await temp(t); await cp(fixture, root, { recursive: true });
  await writeFile(resolve(root, 'test/index.html'), '<script src="../bower_components/web-component-tester/browser.js"></script><script>WCT.loadSuites(["legacy-app_test.html"]);</script>');
  expect((await runHtmlSuite(root,'test/index.html')).passed).toBe(2);
  await writeFile(resolve(root, 'test/missing_test.html'), '<script src="../bower_components/web-component-tester/browser.js"></script><script src="missing.js"></script><script>test("otherwise passes",()=>assert.isTrue(true));</script>');
  await expect(runHtmlSuite(root,'test/missing_test.html')).rejects.toThrow(/HTTP 404/);
});

test('CLI test respeta una configuración Vitest explícita y falla sin pruebas', async (t) => {
  const root = await temp(t);
  await writeFile(resolve(root,'polymer.json'), JSON.stringify({test:{html:[]}}));
  await mkdir(resolve(root,'specs'));
  await writeFile(resolve(root,'specs/example.check.js'), 'import {test,expect} from "vitest";test("custom config",()=>expect(42).toBe(42));');
  await writeFile(resolve(root,'custom.vitest.mjs'), 'export default { test: { include: ["specs/*.check.js"] } };');
  const result = await run(['test','--root',root,'--config-file','custom.vitest.mjs']);
  expect(result.status,result.stderr + result.stdout).toBe(0);
  expect(result.stdout).toContain('passed');
  const empty = await temp(t);
  await writeFile(resolve(empty,'polymer.json'), JSON.stringify({test:{html:[]}}));
  expect((await run(['test','--root',empty])).status).toBe(1);
});
