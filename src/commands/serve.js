import { readFile, stat } from 'node:fs/promises';
import { extname, posix, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { parse as parseJs } from '@babel/parser';
import { loadProject, safeFile, inside, slash } from '../project.js';
import { attr, setAttr, parse, serialize, walk, isScript, parseFragment } from '../html.js';
const require = createRequire(import.meta.url);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain' };

export function polymerPlugin(project, { testing = false } = {}) {
  return {
    name: 'polymer-html-imports',
    configureServer(server) {
      server.watcher.on('change', (file) => {
        if (/\.(html|css|js)$/.test(file)) server.ws.send({ type: 'full-reload' });
      });
      server.middlewares.use(async (req, res, next) => {
        try {
          const url = new URL(req.url, 'http://polymer.local');
          let path = decodeURIComponent(url.pathname).replace(/^\/+/, '');
          if (testing && path.startsWith('__polymer_test/')) {
            const kind = path.slice(15);
            let content;
            if (kind === 'mocha.js') content = await readFile(require.resolve('mocha/mocha.js'));
            else if (kind === 'sinon.js') content = await readFile(require.resolve('sinon/pkg/sinon.js'));
            else if (kind === 'assert.js') {
              const { assertionBundle } = await import('../runtime/legacy-tests.js');
              content = await assertionBundle();
            } else if (kind === 'wct.js') content = await readFile(new URL('../runtime/wct-browser.js', import.meta.url));
            else return next();
            res.setHeader('Content-Type', 'text/javascript'); res.end(content); return;
          }
          const self = `components/${project.name}/`;
          if (path === `components/${project.name}`) {
            res.writeHead(302, { Location: `/${self}` }); res.end(); return;
          }
          if (path.startsWith(self)) path = path.slice(self.length);
          else if (path.startsWith('components/')) path = `${project.componentDir}/${path.slice(11)}`;
          if (!path) path = project.entrypoint;
          // Vite's internal endpoints and ESM requests retain Vite's normal pipeline.
          if (path.startsWith('@') || path.startsWith('__')) return next();
          if (path.split('/').some((part) => part.startsWith('.') || part === 'node_modules' && project.legacy)) {
            res.statusCode = 403; res.end('Forbidden'); return;
          }
          let full;
          try {
            const requested = resolve(project.root, path);
            if (!inside(project.root, requested)) throw new Error('Ruta fuera del proyecto');
            if ((await stat(requested)).isDirectory()) path += `${path.endsWith('/') ? '' : '/'}index.html`;
            full = await safeFile(project.root, path);
          } catch (error) {
            if (error.code === 'ENOENT' && !extname(path) && req.headers.accept?.includes('text/html')) {
              path = project.entrypoint; full = await safeFile(project.root, path);
            } else {
              res.statusCode = error.code === 'ENOENT' ? 404 : 403; res.end('Not found'); return;
            }
          }
          const ext = extname(path);
          const viteUrl = posix.join('/@fs/', slash(full)) + url.search;
          if (!project.legacy && ext !== '.html') { req.url = viteUrl; return next(); }
          let content = await readFile(full);
          if (project.legacy && /\.m?js$/.test(path)) {
            try { if (parseJs(content.toString(), { sourceType: 'unambiguous' }).program.sourceType === 'module') { req.url = viteUrl; return next(); } } catch { /* Classic parse errors are reported by the browser. */ }
          }
          if (ext === '.html') {
            const document = parse(content.toString());
            for (const { node } of walk(document)) {
              if (isScript(node) && attr(node, 'type') === 'module' && attr(node, 'src')) {
                const src = attr(node, 'src');
                setAttr(node, 'src', `${src}${src.includes('?') ? '&' : '?'}polymer-module`);
              }
              if (testing && node.tagName === 'script' && /web-component-tester\/browser\.js(?:[?#]|$)/.test(attr(node, 'src') ?? '')) {
                const scripts = parseFragment('<script src="/__polymer_test/mocha.js"></script><script src="/__polymer_test/assert.js"></script><script src="/__polymer_test/sinon.js"></script><script src="/__polymer_test/wct.js"></script>').childNodes;
                const siblings = node.parentNode.childNodes;
                siblings.splice(siblings.indexOf(node), 1, ...scripts);
                for (const child of scripts) child.parentNode = node.parentNode;
              }
            }
            const head = document.childNodes.find((n) => n.tagName === 'html')?.childNodes.find((n) => n.tagName === 'head');
            if (!project.legacy) content = await server.transformIndexHtml(url.pathname, serialize(document));
            else {
              const client = parseFragment('<script type="module" src="/@vite/client"></script>').childNodes[0];
              head?.childNodes.push(client);
              content = serialize(document);
            }
          }
          res.setHeader('Content-Type', types[ext] ?? 'application/octet-stream');
          res.setHeader('Cache-Control', 'no-cache');
          if (req.method === 'HEAD') res.end(); else res.end(content);
        } catch (error) { next(error); }
      });
    },
  };
}
export async function serveProject(directory, options = {}) {
  const project = await loadProject(directory);
  const { createServer } = await import('vite');
  const server = await createServer({
    configFile: false, root: project.root, appType: 'custom', publicDir: false,
    plugins: [polymerPlugin(project, options)],
    optimizeDeps: { noDiscovery: project.legacy, include: [] },
    server: { host: options.host ?? '127.0.0.1', port: options.port ?? 8081, strictPort: options.port !== 0, open: options.open ?? false, fs: { strict: true, allow: [project.root] } },
  });
  try { await server.listen(); return server; }
  catch (error) { await server.close(); throw error; }
}
