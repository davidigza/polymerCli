import { createRequire } from 'node:module';
import { rolldown } from 'rolldown';
import { chromium } from 'playwright';
import { serveProject } from '../commands/serve.js';
const require = createRequire(import.meta.url);
let assertionCode;
export async function assertionBundle() {
  if (!assertionCode) assertionCode = (async () => {
    const bundle = await rolldown({ input: '\0assert', plugins: [{ name: 'chai-globals', resolveId(id) { if (id === '\0assert') return id; }, load(id) { if (id === '\0assert') return `import {assert,expect} from ${JSON.stringify(require.resolve('chai'))}; window.assert=assert; window.expect=expect;`; } }] });
    try { return (await bundle.generate({ format: 'iife' })).output[0].code; } finally { await bundle.close(); }
  })();
  return assertionCode;
}
export async function runHtmlSuite(root, file, { timeout = 20000, executablePath } = {}) {
  const server = await serveProject(root, { port: 0, testing: true });
  let browser;
  try {
    browser = await chromium.launch({ headless: true, executablePath });
    const origin = server.resolvedUrls.local[0];
    const visited = new Set();
    async function run(url) {
      if (url.origin !== new URL(origin).origin) throw new Error(`La suite debe pertenecer al proyecto: ${url}`);
      if (visited.has(url.href)) throw new Error(`Suite repetida o ciclo en WCT.loadSuites: ${url.pathname}`);
      visited.add(url.href);
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('response', (response) => {
        if (response.status() >= 400 && new URL(response.url()).pathname !== '/favicon.ico') errors.push(`HTTP ${response.status()}: ${response.url()}`);
      });
      try {
        const response = await page.goto(url.href);
        if (!response.ok()) throw new Error(`HTTP ${response.status()}: ${file}`);
        await page.waitForFunction(() => {
          if (document.readyState !== 'complete') return false;
          const imports = window.HTMLImports;
          if (!imports || imports.ready) return true;
          if (typeof imports.whenReady === 'function' && window.__polymerImportsReady === undefined) {
            window.__polymerImportsReady = false;
            imports.whenReady(() => { window.__polymerImportsReady = true; });
          }
          return window.__polymerImportsReady === true;
        }, null, { timeout }).catch((error) => {
          if (errors.length) throw new Error(error.message + '\n' + errors.join('\n'), { cause: error });
          throw error;
        });
        const children = await page.evaluate(() => window.__polymerLoadedSuites ?? []);
        if (children.length) {
          const aggregate = { passed: 0, failures: 0, errors: [] };
          for (const child of children) {
            const result = await run(new URL(child, url)); aggregate.passed += result.passed;
          }
          if (errors.length) throw new Error(errors.join('\n'));
          return aggregate;
        }
        await page.evaluate(() => {
          if (!window.__polymerRunTests) throw new Error('Suite sin web-component-tester/browser.js; usa specs Vitest para pruebas nuevas');
          window.__polymerRunTests();
        });
        await page.waitForFunction(() => window.__polymerTestResult, null, { timeout });
        const result = await page.evaluate(() => window.__polymerTestResult);
        result.errors.push(...errors.map((message) => ({ title: 'Error de navegador', message })));
        result.failures += errors.length;
        if (result.passed + result.failures === 0) throw new Error(`La suite no ejecutó ninguna prueba: ${file}`);
        if (result.failures) throw new Error(result.errors.map((e) => `${e.title}: ${e.message}\n${e.stack ?? ''}`).join('\n'));
        return result;
      } finally { await page.close(); }
    }
    return await run(new URL(file, origin));
  } finally { await browser?.close(); await server.close(); }
}
