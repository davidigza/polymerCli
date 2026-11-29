import { test, expect } from 'vitest';
import { resolve } from 'node:path';
import { mkdtemp, cp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { serveProject } from '../src/commands/serve.js';
import { buildProject } from '../src/commands/build.js';
import { runHtmlSuite } from '../src/runtime/legacy-tests.js';
import { loadProject } from '../src/project.js';
import { analyzeProject } from '../src/graph.js';
const fixture = resolve('test/fixtures/polymer1');
async function copyFixture(t) {
  const root = await mkdtemp(resolve(tmpdir(), 'polymer1-modern-'));
  await cp(fixture, root, { recursive: true });
  t.onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function checkApp(server, offline = false) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(server.resolvedUrls.local[0]);
    try { await page.waitForFunction(() => document.querySelector('legacy-app')?.$?.message?.textContent === 'Hola Polymer 1', null, { timeout: 8000 }); } catch (error) { throw new Error(error.message + '\nBrowser errors: ' + JSON.stringify(errors)); }
    expect(await page.evaluate(() => Polymer.version)).toBe('1.11.3');
    expect(await page.evaluate(() => window.executionOrder)).toEqual(['first', 'scope-preserved']);
    await page.waitForFunction(() => window.modernModuleValue === 'rolldown-module');
    expect(await page.evaluate(() => document.querySelector('legacy-app').$.image.naturalWidth)).toBe(16);
    const background = await page.evaluate(() => getComputedStyle(document.querySelector('legacy-app').$.icon).backgroundImage);
    expect((await page.request.get(background.slice(5, -2))).status()).toBe(200);
    await page.locator('legacy-app #change').click();
    await page.waitForFunction(() => document.querySelector('legacy-app').$.message.textContent === 'Actualizado');
    await page.evaluate(() => new Promise((resolve) => document.querySelector('legacy-app').loadLazy(resolve)));
    expect(await page.evaluate(() => window.behaviorLoads)).toBe(1);
    expect(await page.evaluate(() => window.uniqueImportLoads)).toBe(1);
    expect(await page.evaluate(() => { const el = document.createElement('lazy-view'); document.body.appendChild(el); return el.greeting; })).toBe('Hola Polymer 1');
    if (offline) {
      await page.evaluate(async () => { await navigator.serviceWorker.register('/service-worker.js'); await navigator.serviceWorker.ready; });
      await page.reload();
      await page.waitForFunction(() => !!navigator.serviceWorker.controller);
      await page.context().setOffline(true);
      await page.reload();
      await page.waitForFunction(() => document.querySelector('legacy-app')?.$?.message?.textContent === 'Hola Polymer 1');
      await page.context().setOffline(false);
    }
    expect(errors).toEqual([]);
  } finally { await browser.close(); }
}

test('analiza Polymer 1 real, imports, módulos y recursos', async () => {
  const graph = await analyzeProject(await loadProject(fixture));
  expect(graph.errors).toEqual([]);
  expect(graph.files.has('bower_components/polymer/polymer.html')).toBe(true);
  expect(graph.files.has('assets/icon.svg')).toBe(true);
  expect(graph.elements.map((e) => e.name)).toContain('legacy-app');
});

test('Vite sirve Polymer 1 con binding, eventos, assets y fragmentos', async () => {
  const server = await serveProject(fixture, { port: 0 });
  try {
    const origin = server.resolvedUrls.local[0];
    expect((await fetch(new URL('/components/polymer-one-fixture/src/legacy-app.html', origin))).status).toBe(200);
    expect((await fetch(new URL('/components/polymer/polymer.html', origin))).status).toBe(200);
    expect((await fetch(new URL('/.env', origin))).status).toBe(403);
    expect((await fetch(new URL('/missing.js', origin))).status).toBe(404);
    await checkApp(server);
  } finally { await server.close(); }
});

test('Rolldown construye variantes bundled/unbundled que funcionan en Chromium', async (t) => {
  const root = await copyFixture(t);
  const result = await buildProject(root);
  expect(result.builds.map((b) => b.name)).toEqual(['unbundled', 'bundled']);
  expect(await readFile(resolve(root, 'build/bundled/src/legacy-app.html'), 'utf8')).toContain('data-polymer-modern-import');
  expect(await readFile(resolve(root, 'build/unbundled/src/legacy-app.html'), 'utf8')).not.toContain('data-polymer-modern-import');
  for (const variant of ['unbundled', 'bundled']) {
    // The output is served as static files by a plain HTTP server, without Vite or its transforms.
    const { staticServer } = await import('./static-server.js');
    const server = await staticServer(resolve(root, 'build', variant));
    try { await checkApp(server, variant === 'bundled'); } finally { await server.close(); }
  }
  expect(await readFile(resolve(root, 'build/bundled/service-worker.js'), 'utf8')).toContain('polymer-modern-');
  expect(JSON.parse(await readFile(resolve(root, 'build/bundled/push-manifest.json'), 'utf8'))['index.html']).toBeDefined();
  await buildProject(root); // repeat replaces only owned output
});

test('ejecuta una suite HTML WCT mediante Mocha, Vitest y Chromium', async () => {
  expect((await runHtmlSuite(fixture, 'test/legacy-app_test.html')).passed).toBe(2);
});

test('build falla sin borrar salida ajena ni escribir fuera del proyecto', async (t) => {
  const root = await copyFixture(t);
  await writeFile(resolve(root, 'keep.txt'), 'preservar');
  await expect(buildProject(root, { outDir: '.' })).rejects.toThrow(/solapa/);
  await expect(buildProject(root, { outDir: '../outside' })).rejects.toThrow(/fuera/);
  expect(await readFile(resolve(root, 'keep.txt'), 'utf8')).toBe('preservar');
});
