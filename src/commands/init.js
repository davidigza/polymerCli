import { mkdir, writeFile, stat, unlink, realpath } from 'node:fs/promises';
import { inside } from '../project.js';
import { resolve, dirname } from 'node:path';
export async function initProject(directory, { name = 'my-app', type, polymerVersion, template } = {}) {
  if (template !== undefined) {
    const match = /^(?:polymer-([12])-)?(application|element)(?::app)?$/.exec(template);
    if (!match) throw new Error(`Plantilla no disponible: ${template}`);
    if (type !== undefined && type !== match[2]) throw new Error('--type no coincide con la plantilla');
    if (polymerVersion !== undefined && match[1] && polymerVersion !== match[1]) throw new Error('--polymer-version no coincide con la plantilla');
    polymerVersion ??= match[1];
    type = match[2];
  }
  type ??= 'application';
  polymerVersion ??= '1';
  if (!['1', '2'].includes(polymerVersion)) throw new Error('--polymer-version debe ser 1 o 2');
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(name) || /^(?:annotation-xml|color-profile|font-face(?:-src|-uri|-format|-name)?|missing-glyph)$/.test(name)) throw new Error('El nombre debe ser un custom element válido, por ejemplo my-app');
  if (!['application', 'element'].includes(type)) throw new Error('Tipo de proyecto inválido: usa application o element');
  const root = resolve(directory);
  const polymer2 = polymerVersion === '2';
  const greeting = `Hola Polymer ${polymerVersion}`;
  const properties = `{ greeting: { type: String, value: '${greeting}' } }`;
  const className = name.split('-').map((part) => part[0].toUpperCase() + part.slice(1)).join('');
  const registration = polymer2
    ? `class ${className} extends Polymer.Element { static get is() { return '${name}'; } static get properties() { return ${properties}; } }\ncustomElements.define(${className}.is, ${className});`
    : `Polymer({ is: '${name}', properties: ${properties} });`;
  const polymerImport = polymer2 ? 'polymer-element.html' : 'polymer.html';
  const element = `<link rel="import" href="../${type === 'element' ? '' : 'bower_components/'}polymer/${polymerImport}">\n<dom-module id="${name}"><template><style>:host { display:block; }</style><h1>[[greeting]]</h1></template>\n<script>${registration}</script></dom-module>\n`;
  const component = type === 'element' ? `${name}.html` : `src/${name}.html`;
  const prefix = type === 'element' ? `/components/${name}/` : '';
  const page = `<!doctype html><html><head><meta charset="utf-8"><script src="${type === 'element' ? '../webcomponentsjs/' : 'bower_components/webcomponentsjs/'}webcomponents-lite.js"></script><link rel="import" href="${component}"></head><body><${name}></${name}></body></html>\n`;
  const config = { entrypoint: 'index.html', ...(type === 'application' ? { shell: component } : {}), sources: type === 'application' ? ['src/**/*'] : [component], builds: [{ preset: 'es6-bundled' }], test: { html: ['test/*_test.html'] } };
  const files = new Map([
    ['bower.json', JSON.stringify({ name, private: true, dependencies: {
      polymer: polymer2 ? 'Polymer/polymer#v2.8.0' : 'Polymer/polymer#v1.11.3',
      webcomponentsjs: polymer2 ? 'webcomponents/webcomponentsjs#v1.3.3' : 'webcomponents/webcomponentsjs#v0.7.24',
    } }, null, 2) + '\n'],
    ['polymer.json', JSON.stringify(config, null, 2) + '\n'],
    [component, element], ['index.html', page],
    ['test/element_test.html', `<!doctype html><html><head><script src="../bower_components/webcomponentsjs/webcomponents-lite.js"></script><script src="../bower_components/web-component-tester/browser.js"></script><link rel="import" href="${type === 'element' ? prefix + component : '../' + component}"></head><body><script>suite('${name}',function(){test('greeting',function(){var el=document.createElement('${name}');document.body.appendChild(el);assert.equal(el.greeting,'${greeting}');el.remove();});});</script></body></html>\n`],
    ['.gitignore', 'bower_components/\nnode_modules/\nbuild/\n.polymer-modern-tests-*/\n'],
    ['README.md', `# ${name}\n\nNode 24+, Polymer ${polymerVersion} y polyfills.\n\nDesde esta CLI: \`polymer install\`, \`polymer serve\`, \`polymer build\`, \`polymer test\`.\n${type === 'element' ? `\nAbre ${prefix} para respetar las rutas de componentes.\n` : ''}`],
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
