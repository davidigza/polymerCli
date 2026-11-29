import { test, expect } from 'vitest';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { buildProject, initProject, migrateComponent, semanticAnalysis } from '../src/index.js';

const run = promisify(execFile);
const cli = resolve('src/cli.js');

async function temp(t) {
  const root = await mkdtemp(resolve(tmpdir(), 'polymer-migrate-'));
  t.onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('migrar traduce propiedades, CSS, bindings y eventos de Polymer 1', async (t) => {
  const root = await temp(t);
  const input = 'my-counter.html';
  const source = `<dom-module id="my-counter"><template>
    <style>:host { display: block; }</style>
    <button on-click="increment" aria-label$="Count: [[count]]">[[count]]</button>
    <input value="[[count]]">
  </template><script>
    Polymer({is: 'my-counter', properties: {count: {type: Number, value: 0, reflectToAttribute: true}},
      increment: function() { this.count++; }
    });
  </script></dom-module>`;
  await writeFile(resolve(root, input), source);
  const preview = await run(process.execPath, [cli, 'migrar', input, '--root', root, '--dry-run']);
  const { output, code, polymerVersion } = JSON.parse(preview.stdout);
  expect(polymerVersion).toBe(1);
  expect(output).toBe('my-counter.lit.js');
  expect(code).toContain('extends LitElement');
  expect(code).toContain('type: Number, attribute: "count", reflect: true');
  expect(code).toContain('static styles = css');
  expect(code).toContain('@click="${this.increment}"');
  expect(code).toContain('aria-label="Count: ${this.count}"');
  expect(code).toContain('.value="${this.count}"');
  await expect(readFile(resolve(root, output))).rejects.toMatchObject({ code: 'ENOENT' });
  await migrateComponent(root, input);
  expect(await readFile(resolve(root, output), 'utf8')).toBe(code);
  expect(await readFile(resolve(root, input), 'utf8')).toBe(source);
  await expect(migrateComponent(root, input)).rejects.toMatchObject({ code: 'EEXIST' });
});

test('genera, analiza y migra un componente de clase Polymer 2', async (t) => {
  const root = await temp(t);
  await initProject(root, { name: 'polymer-two', template: 'polymer-2-application' });
  const input = 'src/polymer-two.html';
  const generated = await readFile(resolve(root, input), 'utf8');
  expect(generated).toContain('extends Polymer.Element');
  expect(generated).toContain('polymer/polymer-element.html');
  const result = await semanticAnalysis(root, { input: [input] });
  expect(result.metadata.elements[0]).toMatchObject({
    tagname: 'polymer-two', superclass: 'Polymer.Element', properties: [{ name: 'greeting' }],
  });
  const migrated = await migrateComponent(root, input, { dryRun: true });
  expect(migrated.polymerVersion).toBe(2);
  expect(migrated.code).toContain("this.greeting = 'Hola Polymer 2'");
  expect(migrated.code).toContain('<h1>${this.greeting}</h1>');
});

test('migrar reconoce Polymer.html y rechaza casos que cambiarían de comportamiento', async (t) => {
  const root = await temp(t);
  const input = 'check-card.js';
  const file = resolve(root, input);
  const source = "class CheckCard extends Polymer.Element { static get template() { return Polymer.html`<p>[[label]]</p>`; } static get properties() { return { label: String }; } } customElements.define('check-card', CheckCard);";
  await writeFile(file, source);
  const result = await migrateComponent(root, input, { dryRun: true });
  expect(result.code).toContain('<p>${this.label}</p>');
  await writeFile(file, source.replace('[[label]]', '{{label}}'));
  await expect(migrateComponent(root, input)).rejects.toThrow(/binding bidireccional/);
  await expect(readFile(resolve(root, 'check-card.lit.js'))).rejects.toMatchObject({ code: 'ENOENT' });
});

test('migrar traduce dom-if con restamp, dom-repeat anidado y controles nativos', async (t) => {
  const root = await temp(t);
  const input = 'migrate-list.html';
  await writeFile(resolve(root, input), `<dom-module id="migrate-list"><template>
    <input value="{{query::input}}">
    <input type="checkbox" checked="{{visible::change}}">
    <template is="dom-if" if="[[visible]]" restamp>
      <dom-repeat items="[[groups]]" as="group" index-as="i">
        <template>
          <h2>[[i]] [[group.title]]</h2>
          <template is="dom-repeat" items="[[group.items]]"><b>[[item]]</b></template>
        </template>
      </dom-repeat>
    </template>
  </template><script>
    Polymer({is: 'migrate-list', properties: {query: String, visible: Boolean, groups: Array}});
  </script></dom-module>`);
  const { code } = await migrateComponent(root, input, { dryRun: true });
  expect(code).toContain('html, nothing');
  expect(code).toContain('this.query = event.currentTarget.value');
  expect(code).toContain('this.visible = event.currentTarget.checked');
  expect(code).toContain('this.visible ? html');
  expect(code).toContain('this.groups ?? []');
  expect(code).toContain('item0?.items ?? []');
  expect(code).toContain('<h2>${index0} ${item0?.title}</h2>');
  expect(code).toContain('<b>${item1}</b>');
  expect(code).not.toContain('dom-repeat');
  expect(code).not.toContain('__POLYMER_LIT_EXPRESSION_');
  const { parse } = await import('@babel/parser');
  expect(() => parse(code, { sourceType: 'module' })).not.toThrow();
});

test('migrar explica las opciones de plantillas que requieren intervención', async (t) => {
  const root = await temp(t);
  const input = 'unsupported-list.html';
  await writeFile(resolve(root, input), `<dom-module id="unsupported-list"><template>
    <template is="dom-if" if="[[visible]]" restamp="[[reset]]"><p>Hola</p></template>
    <template is="dom-repeat" items="[[items]]" sort="sortItems"><p>[[item]]</p></template>
  </template><script>Polymer({is: 'unsupported-list'});</script></dom-module>`);
  await expect(migrateComponent(root, input)).rejects.toThrow(/restamp dinámico.*opciones de dom-repeat/);
});

test('migrar convierte llamadas de plantilla con argumentos estáticos y rechaza expresiones arbitrarias', async (t) => {
  const root = await temp(t);
  const input = 'formatted-item.html';
  const file = resolve(root, input);
  const source = `<dom-module id="formatted-item"><template><span>[[format(title, 'label', -2, false)]]</span></template>
    <script>Polymer({is: 'formatted-item', properties: {title: String}, format(title, label, index, show) { return label + title; }});</script></dom-module>`;
  await writeFile(file, source);
  const { code } = await migrateComponent(root, input, { dryRun: true });
  expect(code).toContain('this.format(this.title, "label", -(2), false)');
  await writeFile(file, source.replace("format(title, 'label', -2, false)", 'title + title'));
  await expect(migrateComponent(root, input)).rejects.toThrow(/binding complejo/);
});

test('migrar extrae CSS y SCSS, resuelve módulos de estilo y conserva la proyección', async (t) => {
  const root = await temp(t);
  const input = 'styled-item.html';
  await writeFile(resolve(root, input), `<dom-module id="shared-theme"><template>
    <style>:host { color: var(--ink, --fallback); }</style>
  </template></dom-module>
  <dom-module id="styled-item">
    <style>:host { display: block; }</style>
    <template><style include="shared-theme">.icon { background: url("./icon.svg"); }</style>
      <content select="[slot=title]"></content><content>Fallback</content><img src="./icon.svg">
    </template>
    <script>Polymer({is: 'styled-item'});</script>
  </dom-module>`);
  const preview = await run(process.execPath, [cli, 'migrar', input, '--root', root, '--style', 'scss', '--dry-run']);
  const { code, stylesheet, styleCode } = JSON.parse(preview.stdout);
  expect(stylesheet).toBe('styled-item.lit.scss');
  expect(code).toContain('import componentStyles from "./styled-item.lit.scss?inline"');
  expect(code).toContain('unsafeCSS(componentStyles)');
  expect(code).toContain('<slot name="title"></slot><slot>Fallback</slot>');
  expect(code).toContain('import asset0 from "./icon.svg?url&no-inline"');
  expect(styleCode).toContain('display: block');
  expect(styleCode).toContain('var(--ink, var(--fallback))');
  expect(styleCode).toContain('url("./icon.svg")');
  await expect(readFile(resolve(root, stylesheet))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(migrateComponent(root, input)).rejects.toThrow(/--style css o --style scss/);
  const result = await migrateComponent(root, input, { style: 'css' });
  expect(result.stylesheet).toBe('styled-item.lit.css');
  expect(await readFile(resolve(root, result.stylesheet), 'utf8')).toBe(styleCode);
  await expect(migrateComponent(root, input, { style: 'scss' })).rejects.toMatchObject({ code: 'EEXIST' });
  await expect(readFile(resolve(root, stylesheet))).rejects.toMatchObject({ code: 'ENOENT' });
});

test('migrar aplana HTML Imports de módulos CSS y ajusta sus recursos al mover la salida', async (t) => {
  const root = await temp(t);
  await mkdir(resolve(root, 'styles'));
  await mkdir(resolve(root, 'generated'));
  await writeFile(resolve(root, 'styles/theme.html'), '<dom-module id="theme"><template><style>::content > .label { background: url(./icon.svg); }</style></template></dom-module>');
  await writeFile(resolve(root, 'theme-item.html'), '<link rel="import" href="./styles/theme.html"><dom-module id="theme-item"><template><style include="theme"></style><content></content></template><script>Polymer({is: "theme-item"});</script></dom-module>');
  const { styleCode } = await migrateComponent(root, 'theme-item.html', { output: 'generated/theme-item.js', style: 'css', dryRun: true });
  expect(styleCode).toBe('::slotted(.label) { background: url("../styles/icon.svg"); }\n');
  await writeFile(resolve(root, 'styles/theme.html'), '<script>Polymer({is: "other-item"});</script>');
  await expect(migrateComponent(root, 'theme-item.html', { style: 'css' })).rejects.toThrow(/solo módulos de estilo/);
});

test('build empaqueta una hoja importada como texto y conserva sus recursos locales', async (t) => {
  const root = await temp(t);
  await mkdir(resolve(root, 'src'));
  await writeFile(resolve(root, 'index.html'), '<script type="module" src="/src/index.js"></script>');
  await writeFile(resolve(root, 'src/index.js'), 'import style from "./style.css?inline"; import icon from "./icon.svg?url&no-inline"; window.styleSource = [style, icon];');
  await writeFile(resolve(root, 'src/style.css'), '/* url(./unused.png) */ p { background: url(./icon.svg#mark); }');
  await writeFile(resolve(root, 'src/icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" id="mark"></svg>');
  const result = await buildProject(root, { preset: 'es6-bundled' });
  const output = resolve(root, 'build', result.builds[0].name);
  const entry = (await readdir(resolve(output, '_polymer'))).find((file) => file.endsWith('.js'));
  const module = await readFile(resolve(output, '_polymer', entry), 'utf8');
  expect(module).toContain('../src/icon.svg#mark');
  expect(await readFile(resolve(output, 'src/icon.svg'), 'utf8')).toContain('id="mark"');
});

test('migrar emite un condicional persistente y repeat con una clave explícita', async (t) => {
  const root = await temp(t);
  const input = 'retained-list.html';
  await writeFile(resolve(root, input), `<dom-module id="retained-list"><template>
    <template is="dom-if" if="[[open]]"><input></template>
    <template is="dom-repeat" items="[[rows]]" data-lit-key="record.id"><div>[[item.label]]</div></template>
  </template><script>Polymer({is:'retained-list',properties:{open:Boolean,rows:Array}});</script></dom-module>`);
  const { code, blocked, diagnostics } = await migrateComponent(root, input, { dryRun: true });
  expect(blocked).toBe(false);
  expect(diagnostics).toEqual([]);
  expect(code).toContain('retainWhen(this.open, () => html`<input>`)');
  expect(code).toContain("import { repeat } from 'lit/directives/repeat.js'");
  expect(code).toContain('repeat((this.rows ?? []), (item0) => item0?.record?.id');
});

test('dry-run reúne diagnósticos de imports, estilos, plantillas y sincronización sin generar archivos', async (t) => {
  const root = await temp(t);
  const input = 'review-panel.html';
  await writeFile(resolve(root, 'shared.html'), '<dom-module id="theme"><template><style>\n  :host { @apply --theme; }\n</style></template></dom-module>');
  await writeFile(resolve(root, input), `<link rel="import" href="./missing.html">
<link rel="import" href="./shared.html">
<dom-module id="review-panel"><template>
  <style include="theme"></style>
  <button on-tap="handle">[[label]]</button>
</template><script>
Polymer({is:'review-panel',properties:{
  label:{type:String,computed:'compute(name)',notify:true,observer:'changed'}
}});
</script></dom-module>`);
  const result = await migrateComponent(root, input, { dryRun: true, style: 'css' });
  expect(result.blocked).toBe(true);
  expect(result.code).toBeUndefined();
  expect(result.diagnostics).toEqual(expect.arrayContaining([
    expect.objectContaining({ file: input, line: 1, column: 1, message: expect.stringContaining('missing.html') }),
    expect.objectContaining({ file: 'shared.html', line: 2, column: 11, message: expect.stringContaining('@apply') }),
    expect.objectContaining({ file: input, line: 5, column: 11, message: expect.stringContaining('evento Polymer: tap') }),
    expect.objectContaining({ file: input, line: 8, message: expect.stringContaining('opción computed') }),
    expect.objectContaining({ file: input, line: 8, message: expect.stringContaining('evento -changed') }),
    expect.objectContaining({ file: input, line: 8, message: expect.stringContaining('efectos síncronos') }),
  ]));
  try {
    await run(process.execPath, [cli, 'migrar', input, '--root', root, '--style', 'css', '--dry-run', '--json']);
    expect.unreachable('La vista previa bloqueada debe terminar con código 1');
  } catch (error) {
    expect(error.code).toBe(1);
    expect(JSON.parse(error.stdout)).toEqual(result);
  }
  await expect(readFile(resolve(root, 'review-panel.lit.js'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(readFile(resolve(root, 'review-panel.lit.css'))).rejects.toMatchObject({ code: 'ENOENT' });
});

test('conserva el nombre original de la clase y su getter is', async (t) => {
  const root = await temp(t);
  const input = 'named-card.html';
  await writeFile(resolve(root, input), `<dom-module id="named-card"><template><button on-click="read">Leer</button></template><script>
  class LegacyCard extends Polymer.Element {
    static get is() { return 'named-card'; }
    read() { return LegacyCard.is; }
  }
  customElements.define(LegacyCard.is, LegacyCard);
  </script></dom-module>`);
  const { code } = await migrateComponent(root, input, { dryRun: true });
  expect(code).toContain('export class LegacyCard extends LitElement');
  expect(code).toContain("static get is() { return 'named-card'; }");
  expect(code).toContain('return LegacyCard.is;');
  expect(code).toContain('customElements.define("named-card", LegacyCard);');
});

test('migra fábricas abreviadas de valores iniciales sin compartir sus resultados', async (t) => {
  const root = await temp(t);
  const input = 'default-card.html';
  await writeFile(resolve(root, input), `<dom-module id="default-card"><template>[[items.length]]</template><script>
  Polymer({is: 'default-card', properties: {
    items: { type: Array, value() { return [1]; } },
    options: { type: Object, value: function () { return { active: true }; } }
  }});
  </script></dom-module>`);
  const { code } = await migrateComponent(root, input, { dryRun: true });
  const declaration = code.slice(code.indexOf('export class ')).split('\n\ncustomElements.define')[0].replace('export class', 'return class');
  const Component = Function('LitElement', declaration)(class {});
  const first = new Component();
  const second = new Component();
  expect(first.items).toEqual([1]);
  expect(first.options).toEqual({ active: true });
  expect(first.items).not.toBe(second.items);
  expect(first.options).not.toBe(second.options);
});

test('declara solo las propiedades implícitas del host como reactivas internas', async (t) => {
  const root = await temp(t);
  const input = 'count-card.html';
  await writeFile(resolve(root, input), `<dom-module id="count-card"><template>
    <input value="{{query::input}}">
    <button on-click="add">[[format(count, query)]] [[count]]</button>
    <template is="dom-repeat" items="[[rows]]" as="row">[[row.label]] [[index]]</template>
  </template><script>Polymer({is:'count-card', properties:{ rows:Array },
    format(count, query) { return (count ?? 0) + (query ?? ''); },
    add() { this.count = (this.count ?? 0) + 1; }
  });</script></dom-module>`);
  const { code } = await migrateComponent(root, input, { dryRun: true });
  expect(code).toContain('count: { attribute: false }');
  expect(code).toContain('query: { attribute: false }');
  expect(code).toContain('rows: { type: Array, attribute: "rows" }');
  expect(code).not.toMatch(/^    (add|format|row|index):/m);
});
