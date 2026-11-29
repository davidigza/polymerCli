import { test, expect } from 'vitest';
import { mkdtemp, writeFile, cp, rm, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { semanticAnalysis } from '../src/commands/semantic.js';
const fixture = resolve('test/fixtures/polymer1');
async function temp(t) {
  const root = await mkdtemp(resolve(tmpdir(),'polymer-semantic-'));
  t.onTestFinished(()=>rm(root,{recursive:true,force:true})); return root;
}
test('conserva el esquema original de análisis y comportamientos Polymer 1', async () => {
  const result = await semanticAnalysis(fixture);
  expect(result.metadata.schema_version).toBe('1.0.0');
  expect(result.metadata.elements.map((e)=>e.tagname)).toContain('legacy-app');
  expect(result.metadata.metadata.polymer.behaviors[0].properties.map((p)=>p.name)).toContain('greeting');
  expect((await semanticAnalysis(fixture,{mode:'lint'})).warnings).toEqual([]);
});
test('polymer-1 detecta bindings a propiedades desconocidas', async (t) => {
  const root = await temp(t); await cp(fixture,root,{recursive:true});
  const file = resolve(root,'src/legacy-app.html');
  await writeFile(file,(await readFile(file,'utf8')).replace('[[greeting]]','[[unknownBinding]]'));
  const result = await semanticAnalysis(root,{mode:'lint',rules:['polymer-1']});
  expect(result.warnings.map((w)=>w.code)).toContain('databind-with-unknown-property');
});
test('autofix aplica la regla original y vuelve a validar el resultado', async (t) => {
  const root = await temp(t);
  await writeFile(resolve(root,'polymer.json'),'{}');
  await writeFile(resolve(root,'index.html'),'<dom-module id="fix-me"><style>:host { color:red; }</style><template>text</template></dom-module>');
  const result = await semanticAnalysis(root,{mode:'lint',rules:['style-into-template'],fix:true});
  expect(result.changed).toEqual(['index.html']);
  expect(result.warnings).toEqual([]);
  expect(await readFile(resolve(root,'index.html'),'utf8')).toContain('<template><style>');
});
test('respeta ignoreWarnings y rechaza reglas inexistentes', async (t) => {
  const root = await temp(t);
  await writeFile(resolve(root,'polymer.json'),JSON.stringify({lint:{rules:['polymer-1'],ignoreWarnings:['undefined-elements']}}));
  await writeFile(resolve(root,'index.html'),'<unknown-element></unknown-element>');
  expect((await semanticAnalysis(root,{mode:'lint'})).warnings).toEqual([]);
  await expect(semanticAnalysis(root,{mode:'lint',rules:['not-a-rule']})).rejects.toThrow();
});

test('recupera reglas de nombres, orden, behaviors y delimitadores', async (t) => {
  const root = await temp(t);
  await writeFile(resolve(root, 'index.html'), `<script>
    Polymer({is: 'demo-widget', behaviours: []});
    Polymer({is: 'invalid'});
  </script><dom-module id="demo-widget"><template><span>[[name]</span></template></dom-module>`);
  const result = await semanticAnalysis(root, { mode: 'lint' });
  expect(result.warnings.map(({ code }) => code)).toEqual(expect.arrayContaining([
    'behaviors-spelling', 'element-before-dom-module', 'unbalanced-delimiters', 'invalid-element-name',
  ]));
  expect(result.warnings.find(({ code }) => code === 'unbalanced-delimiters').range.start.line).toBe(3);
});

test('polymer-2-hybrid corrige el atributo name de dom-module sin reserializar HTML', async (t) => {
  const root = await temp(t);
  const source = "<!--original--><dom-module name='demo-widget'><template>[[name]]</template><script>Polymer({is: 'demo-widget', properties: {name: String}});</script></dom-module>";
  const file = resolve(root, 'index.html');
  await writeFile(file, source);
  const result = await semanticAnalysis(root, { mode: 'lint', rules: ['polymer-2-hybrid'], fix: true });
  expect(result.warnings).toEqual([]);
  expect(result.changed).toEqual(['index.html']);
  expect(await readFile(file, 'utf8')).toBe(source.replace("name='demo-widget'", "id='demo-widget'"));
});

test('polymer-2 detecta super y createElement y combina correcciones CSS con estilos fuera del template', async (t) => {
  const root = await temp(t);
  const file = resolve(root, 'index.html');
  await writeFile(file, `<dom-module id="demo-widget"><style>:host >>> span { @apply(--theme); color: var(--color, --fallback); }</style><template></template>
    <script>class Demo extends Polymer.Element { connectedCallback() {} }
    customElements.define('demo-widget', Demo);
    document.createElement('button', { is: 'demo-widget' });
    </script></dom-module>`);
  const result = await semanticAnalysis(root, { mode: 'lint', rules: ['polymer-2'], fix: true });
  expect(await readFile(file, 'utf8')).toContain('<template><style>:host >>> span { @apply --theme; color: var(--color, var(--fallback)); }</style>');
  expect(result.warnings.map(({ code }) => code)).toEqual(expect.arrayContaining([
    'call-super-in-callbacks', 'create-element-is-property-extension', 'deprecated-shadow-dom-selectors',
  ]));
  expect(result.warnings.map(({ code }) => code)).not.toContain('at-apply-with-parens');
});

test('lint distingue métodos reales de propiedades llamadas en bindings y observers', async (t) => {
  const root = await temp(t);
  await writeFile(resolve(root, 'index.html'), `<dom-module id="demo-widget"><template>[[format(label)]] [[label(label)]]</template><script>
    Polymer({is: 'demo-widget', properties: {label: {type: String, observer: 'missing'}},
      format(label) { return label; }
    });</script></dom-module>`);
  const result = await semanticAnalysis(root, { mode: 'lint', rules: ['databinding-calls-must-be-functions'] });
  expect(result.warnings.map(({ message }) => message)).toEqual([
    'missing no es un método conocido de demo-widget', 'label no es un método conocido de demo-widget',
  ]);
});
