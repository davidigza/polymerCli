import { mkdir, writeFile, stat, unlink, realpath } from 'node:fs/promises';
import { inside } from '../project.js';
import { resolve, dirname } from 'node:path';
export async function initProject(directory, { name = 'my-app', type = 'application', polymerVersion = '1' } = {}) {
  if (polymerVersion !== '1') throw new Error('El generador actual crea proyectos Polymer 1; no se cambiará la versión silenciosamente');
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(name) || /^(?:annotation-xml|color-profile|font-face(?:-src|-uri|-format|-name)?|missing-glyph)$/.test(name)) throw new Error('El nombre debe ser un custom element válido, por ejemplo my-app');
  if (!['application', 'element'].includes(type)) throw new Error('Tipo de proyecto inválido: usa application o element');
  const root = resolve(directory);
  const element = `<link rel="import" href="${type === 'element' ? '../polymer/polymer.html' : '../bower_components/polymer/polymer.html'}">\n<dom-module id="${name}"><template><style>:host { display:block; }</style><h1>[[greeting]]</h1></template>\n<script>Polymer({ is: '${name}', properties: { greeting: { type: String, value: 'Hola Polymer 1' } } });</script></dom-module>\n`;
  const component = type === 'element' ? `${name}.html` : `src/${name}.html`;
  const prefix = type === 'element' ? `/components/${name}/` : '';
  const page = `<!doctype html><html><head><meta charset="utf-8"><script src="${type === 'element' ? '../webcomponentsjs/' : 'bower_components/webcomponentsjs/'}webcomponents-lite.js"></script><link rel="import" href="${component}"></head><body><${name}></${name}></body></html>\n`;
  const config = { entrypoint: 'index.html', ...(type === 'application' ? { shell: component } : {}), sources: type === 'application' ? ['src/**/*'] : [component], builds: [{ preset: 'es6-bundled' }], test: { html: ['test/*_test.html'] } };
  const files = new Map([
    ['bower.json', JSON.stringify({ name, private: true, dependencies: { polymer: 'Polymer/polymer#v1.11.3', webcomponentsjs: 'webcomponents/webcomponentsjs#v0.7.24' } }, null, 2) + '\n'],
    ['polymer.json', JSON.stringify(config, null, 2) + '\n'],
    [component, element], ['index.html', page],
    ['test/element_test.html', `<!doctype html><html><head><script src="../bower_components/webcomponentsjs/webcomponents-lite.js"></script><script src="../bower_components/web-component-tester/browser.js"></script><link rel="import" href="${type === 'element' ? prefix + component : '../' + component}"></head><body><script>suite('${name}',function(){test('greeting',function(){var el=document.createElement('${name}');document.body.appendChild(el);assert.equal(el.greeting,'Hola Polymer 1');el.remove();});});</script></body></html>\n`],
    ['.gitignore', 'bower_components/\nnode_modules/\nbuild/\n.polymer-modern-tests-*/\n'],
    ['README.md', `# ${name}\n\nNode 24+, Polymer 1 y polyfills.\n\nDesde esta CLI: \`polymer install\`, \`polymer serve\`, \`polymer build\`, \`polymer test\`.\n${type === 'element' ? `\nAbre ${prefix} para respetar las rutas de componentes.\n` : ''}`],
  ]);
  for (const path of files.keys()) {
    try { await stat(resolve(root, path)); throw new Error(`No se sobrescribirá ${path}`); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  await mkdir(root, { recursive: true });
  const created = [];
  try {
    for (const [path, content] of files) {
      await mkdir(dirname(resolve(root, path)), { recursive: true });
      if (!inside(await realpath(root), await realpath(dirname(resolve(root, path))))) throw new Error('Ruta de plantilla fuera del proyecto');
      await writeFile(resolve(root, path), content, { flag: 'wx' }); created.push(path);
    }
  } catch (error) {
    for (const path of created.reverse()) await unlink(resolve(root, path));
    throw error;
  }
  return { root, name, type, files: created, next: 'polymer install; polymer serve' };
}
