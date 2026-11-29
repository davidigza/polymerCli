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
