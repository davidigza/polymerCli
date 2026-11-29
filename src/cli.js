#!/usr/bin/env node
import metadata from '../package.json' with { type: 'json' };
import { parseArgs } from 'node:util';
import { inspectProject } from './doctor.js';
const common = ['help','version','json','root','verbose'];
const commandOptions = {
  doctor: [], analyze: ['format','input'], lint: ['input','rules','fix','edits','watch'],
  serve: ['port','hostname','host','open','protocol','key','cert','proxy-path','proxy-target','compile'],
  build: ['out-dir','name','preset','bundle','js-minify','css-minify','html-minify','js-compile','add-service-worker','add-push-manifest','insert-prefetch-links','base-path','auto-base-path'],
  init: ['name','type','polymer-version'],
  install: ['dry-run','ignore-scripts','offline','variants'],
  test: ['browser','watch','persistent','html','config-file','skip-selenium-install'],
  migrar: ['output','dry-run','style'],
};
const help = `polymer-modern — CLI para proyectos Polymer en Node.js 24+\n\nUso: polymer <comando> [opciones]\n\n  init     [polymer-{1,2}-{application,element}] [--name my-element] [--type application|element] [--polymer-version 1|2]\n  install  [--dry-run] [--ignore-scripts] [--offline] [--variants] (alias: i)\n  serve    [--port 8081] [--hostname 127.0.0.1] [--open] [--compile always|never|auto]\n           [--protocol https --key key.pem --cert cert.pem] [--proxy-path /api --proxy-target URL]\n  build    [--preset es6-bundled|es6-unbundled|es5-bundled] [--out-dir build] [--auto-base-path]\n  test     [--html 'test/*_test.html'] [--browser chromium] [--watch] [--skip-selenium-install]\n  analyze  [--format polymer|graph] [--json]\n  lint     [--rules polymer-1] [--fix] [--watch] [--json]\n  doctor   [--json]\n  migrar   componente.html [--output componente.lit.js] [--style inline|css|scss] [--dry-run]\n\nOpciones comunes: --root ruta, --help, --version\nPolymer 1 y 2: HTML Imports, scripts clásicos, Bower y polyfills.\nConsulta README.md y docs/compatibility.md para el alcance de compatibilidad.\n`;
try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean', short: 'h' }, version: { type: 'boolean' }, json: { type: 'boolean' }, verbose: { type: 'boolean', short: 'v' },
    root: { type: 'string', default: process.cwd() }, port: { type: 'string', short: 'p' }, hostname: { type: 'string' }, host: { type: 'string' }, open: { type: 'boolean' },
    'out-dir': { type: 'string' }, name: { type: 'string' }, preset: { type: 'string' }, bundle: { type: 'boolean' },
    'js-minify': { type: 'boolean' }, 'css-minify': { type: 'boolean' }, 'html-minify': { type: 'boolean' }, 'js-compile': { type: 'boolean' },
    'add-service-worker': { type: 'boolean' }, 'add-push-manifest': { type: 'boolean' }, 'insert-prefetch-links': { type: 'boolean' }, 'base-path': { type: 'string' },
    protocol: { type: 'string' }, key: { type: 'string' }, cert: { type: 'string' }, 'proxy-path': { type: 'string' }, 'proxy-target': { type: 'string' },
    offline: { type: 'boolean' }, variants: { type: 'boolean' },
    'auto-base-path': { type: 'boolean' },
    output: { type: 'string' }, style: { type: 'string' },
    compile: { type: 'string' }, 'skip-selenium-install': { type: 'boolean' },
    type: { type: 'string' }, 'polymer-version': { type: 'string' }, 'dry-run': { type: 'boolean' }, 'ignore-scripts': { type: 'boolean' },
    browser: { type: 'string' }, watch: { type: 'boolean' }, persistent: { type: 'boolean' }, html: { type: 'string' }, 'config-file': { type: 'string' },
    format: { type: 'string' }, input: { type: 'string', multiple: true, short: 'i' }, rules: { type: 'string', multiple: true, short: 'r' }, fix: { type: 'boolean' }, edits: { type: 'string', multiple: true, short: 'e' },
  } });
  const [invoked, ...extra] = positionals;
  const command = invoked === 'i' ? 'install' : invoked === 'migrate' ? 'migrar' : invoked;
  if (values.version) console.log(`polymer-cli-modern ${metadata.version}`);
  else if (values.help || !command || command === 'help') console.log(help);
  else {
    if (!commandOptions[command]) throw new Error(`Comando no disponible: ${command}. Consulta --help.`);
    if (command === 'migrar' && extra.length !== 1) throw new Error('Uso: polymer migrar <componente.html> [--output componente.lit.js] [--style inline|css|scss] [--dry-run]');
    if (extra.length && !['lint','analyze','migrar'].includes(command) && !(command === 'init' && extra.length === 1)) throw new Error('Argumentos adicionales no reconocidos; consulta --help');
    for (const key of Object.keys(values)) if (![...common, ...commandOptions[command]].includes(key)) throw new Error(`--${key} no es una opción de ${command}`);
    const output = (data) => console.log(values.json ? JSON.stringify(data, null, 2) : typeof data === 'string' ? data : JSON.stringify(data, null, 2));
    if (command === 'doctor') {
      const report = await inspectProject(values.root); output(report); if (!report.healthy) process.exitCode = 1;
    } else if (command === 'migrar') {
      const { migrateComponent } = await import('./commands/migrate.js');
      const report = await migrateComponent(values.root, extra[0], { output: values.output, dryRun: values['dry-run'], style: values.style });
      output(report);
      if (report.blocked) process.exitCode = 1;
    } else if (command === 'serve') {
      const port = values.port === undefined ? 8081 : Number(values.port);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port debe estar entre 0 y 65535');
      const { serveProject } = await import('./commands/serve.js');
      const server = await serveProject(values.root, {
        port, host: values.hostname ?? values.host, open: values.open,
        protocol: values.protocol, key: values.key, cert: values.cert, compile: values.compile,
        proxyPath: values['proxy-path'], proxyTarget: values['proxy-target'],
      });
      server.printUrls();
      const { loadProject } = await import('./project.js'); const project = await loadProject(values.root);
      if (project.legacy) console.log(`Componentes: ${server.resolvedUrls.local[0] ?? server.resolvedUrls.network[0] ?? '/'}components/${project.name}/`);
      let closing = false;
      for (const signal of ['SIGINT','SIGTERM']) process.once(signal, async () => { if (closing) return; closing = true; await server.close(); });
    } else if (command === 'build') {
      const { buildProject } = await import('./commands/build.js');
      const options = {};
      for (const key of ['name','preset','bundle']) if (values[key] !== undefined) options[key] = values[key];
      for (const prefix of ['js','css','html']) for (const key of ['minify','compile']) {
        if (values[`${prefix}-${key}`] !== undefined) (options[prefix] ??= {})[key] = values[`${prefix}-${key}`];
      }
      for (const [flag, key] of Object.entries({ 'out-dir':'outDir','add-service-worker':'addServiceWorker','add-push-manifest':'addPushManifest','insert-prefetch-links':'insertPrefetchLinks','base-path':'basePath' })) if (values[flag] !== undefined) options[key] = values[flag];
      if (values['auto-base-path']) options.autoBasePath = true;
      output(await buildProject(values.root, options));
    } else if (command === 'init') {
      const { initProject } = await import('./commands/init.js'); output(await initProject(values.root, { name: values.name, type: values.type, polymerVersion: values['polymer-version'], template: extra[0] }));
    } else if (command === 'install') {
      const { installProject } = await import('./commands/install.js'); output(await installProject(values.root, { dryRun: values['dry-run'], ignoreScripts: values['ignore-scripts'], offline: values.offline, variants: values.variants }));
    } else if (command === 'analyze' || command === 'lint') {
      const input = [...(values.input ?? []), ...extra];
      if (command === 'analyze' && values.format === 'graph') {
        const { analyze } = await import('./commands/analyze.js');
        const report = await analyze(values.root, { input: input.length ? input : undefined }); output(report); if (report.errors.length) process.exitCode = 1;
      } else {
        if (values.format && values.format !== 'polymer') throw new Error('--format debe ser polymer o graph');
        const { semanticAnalysis } = await import('./commands/semantic.js');
        const run = async () => {
          const result = await semanticAnalysis(values.root, { mode: command, input: input.length ? input : undefined, rules: values.rules, fix: values.fix, edits: values.edits });
          output(command === 'analyze' ? result.metadata : result);
          process.exitCode = command === 'lint' ? (result.warnings.length ? 1 : 0) : (result.warnings.some((warning) => warning.severity === 0) ? 1 : 0);
        };
        await run();
        if (values.watch) {
          const { watch } = await import('node:fs');
          let timer, busy = false, queued = false;
          const rerun = async () => {
            if (busy) { queued = true; return; }
            busy = true;
            try { do { queued = false; await run(); } while (queued); } catch (error) { console.error(error.message); process.exitCode = 1; }
            finally { busy = false; }
          };
          const watcher = watch(values.root, { recursive: true }, (_, file) => {
            if (!file || /(?:^|[\\/])(?:node_modules|bower_components|build|\.git|\.polymer-modern)/.test(file)) return;
            clearTimeout(timer); timer = setTimeout(rerun,100);
          });
          for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => { clearTimeout(timer); watcher.close(); });
        }
      }
    } else if (command === 'test') {
      const { testProject } = await import('./commands/test.js');
      const result = await testProject(values.root, { browser: values.browser, watch: values.watch || values.persistent, html: values.html, configFile: values['config-file'] });
      if (result.close) for (const signal of ['SIGINT','SIGTERM']) process.once(signal, async () => { await result.close(); });
      else if (result.failed) process.exitCode = 1;
    }
  }
} catch (error) { console.error(error.message); if (process.argv.includes('--verbose')) console.error(error.stack); process.exitCode = 1; }
