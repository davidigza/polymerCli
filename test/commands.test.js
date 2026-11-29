import { test, expect } from 'vitest';
import { mkdtemp, readFile, writeFile, cp, mkdir, symlink, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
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

test('acepta plantilla posicional e instala con el alias y modo offline', async (t) => {
  const root = await temp(t);
  const generated = await run(['init', 'polymer-1-element:app', '--root', root, '--name', 'legacy-element']);
  expect(generated.stderr).toBe('');
  expect(generated.status).toBe(0);
  expect(JSON.parse(generated.stdout).type).toBe('element');
  const manifestPath = resolve(root, 'bower.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.variants = { alternate: { dependencies: { polymer: 'Polymer/polymer#v1.10.0' } } };
  await writeFile(manifestPath, JSON.stringify(manifest));
  const install = await run(['i', '--root', root, '--offline', '--variants', '--dry-run']);
  expect(install.status).toBe(0);
  const { plans } = JSON.parse(install.stdout);
  expect(plans[0].args).toContain('--offline');
  expect(plans[1]).toMatchObject({ variant: 'alternate', directory: 'bower_components-alternate' });
});

test('auto-base-path aplica el nombre de cada variante configurada', async (t) => {
  const root = await temp(t);
  await cp(fixture, root, { recursive: true });
  const index = resolve(root, 'index.html');
  await writeFile(index, (await readFile(index, 'utf8')).replace('<head>', '<head><base href="/">'));
  expect((await run(['build', '--root', root, '--auto-base-path'])).status).toBe(0);
  for (const name of ['bundled', 'unbundled']) {
    expect(await readFile(resolve(root, 'build', name, 'index.html'), 'utf8')).toMatch(new RegExp(`<base href=["']?/${name}/`));
  }
});

test('sirve un prefijo mediante proxy y conserva las rutas vecinas', async () => {
  const upstream = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    if (req.url === '/api?query=1') {
      res.end('consulta recibida');
    } else if (req.url === '/api/item') {
      res.end('ruta recibida');
    } else {
      res.statusCode = 400;
      res.end('solicitud inesperada');
    }
  });
  await new Promise((resolve, reject) => upstream.once('error', reject).listen(0, '127.0.0.1', resolve));
  let server;
  try {
    server = await serveProject(fixture, { port: 0, proxyPath: '/api', proxyTarget: `http://127.0.0.1:${upstream.address().port}` });
    const origin = server.resolvedUrls.local[0];
    expect(await (await fetch(new URL('/api?query=1', origin))).text()).toBe('consulta recibida');
    expect(await (await fetch(new URL('/api/item', origin))).text()).toBe('ruta recibida');
    expect((await fetch(new URL('/api-other', origin))).status).toBe(404);
  } finally {
    await server?.close();
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test('compila scripts clásicos externos e inline al servir con compile always', async (t) => {
  const root = await temp(t);
  await writeFile(resolve(root, 'bower.json'), '{"name":"compile-fixture"}');
  await writeFile(resolve(root, 'index.html'), '<script>window.inline = () => 1;</script><script src="/classic.js"></script>');
  await writeFile(resolve(root, 'classic.js'), 'window.external = () => 2;');
  const server = await serveProject(root, { port: 0, compile: 'always' });
  try {
    const origin = server.resolvedUrls.local[0];
    expect(await (await fetch(origin)).text()).toContain('window.inline = function');
    expect(await (await fetch(new URL('/classic.js', origin))).text()).toContain('window.external = function');
  } finally {
    await server.close();
  }
});

test('Vite sirve dependencias npm optimizadas sin exponer archivos ocultos', async (t) => {
  const root = await temp(t);
  const dependency = resolve(root, 'node_modules/migration-dependency');
  await mkdir(dependency, { recursive: true });
  await writeFile(resolve(root, 'package.json'), '{"name":"migration-test","type":"module","dependencies":{"migration-dependency":"1.0.0"}}');
  await writeFile(resolve(dependency, 'package.json'), '{"name":"migration-dependency","version":"1.0.0","type":"module","exports":"./index.js"}');
  await writeFile(resolve(dependency, 'index.js'), 'export const label = "optimizado";');
  await writeFile(resolve(root, 'index.html'), '<script type="module" src="/main.js"></script><p></p>');
  await writeFile(resolve(root, 'main.js'), 'import { label } from "migration-dependency"; document.querySelector("p").textContent = label;');
  await writeFile(resolve(root, '.private'), 'PRIVATE=fixture');
  const server = await serveProject(root, { port: 0 });
  let browser;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage();
    const origin = server.resolvedUrls.local[0];
    const [optimized] = await Promise.all([
      page.waitForResponse((response) => response.url().includes('/.vite/deps/migration-dependency.js')),
      page.goto(origin),
    ]);
    expect(optimized.status()).toBe(200);
    await page.waitForFunction(() => document.querySelector('p').textContent === 'optimizado');
    expect((await fetch(new URL('/.private', origin))).status).toBe(403);
  } finally {
    await browser?.close();
    await server.close();
  }
});

test('las suites WCT esperan HTMLImports.whenReady de Polymer 2', async (t) => {
  const root = await temp(t);
  await writeFile(resolve(root, 'bower.json'), '{"name":"imports-fixture"}');
  await writeFile(resolve(root, 'index.html'), `<script>
    window.HTMLImports = { whenReady(callback) { setTimeout(() => {
      window.imported = true;
      callback();
    }, 100); } };
  </script><script src="/bower_components/web-component-tester/browser.js"></script>
  <script>test('importado', () => assert.isTrue(window.imported));</script>`);
  expect((await runHtmlSuite(root, 'index.html', { timeout: 2500 })).passed).toBe(1);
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
