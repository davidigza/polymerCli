import { readFile, writeFile } from 'node:fs/promises';
import { analyzeProject } from '../graph.js';
import { attr, walk } from '../html.js';
import { inspectComponents, declaredProperties, member, memberName, syntax } from '../component.js';
import { loadProject, projectSources, safeFile } from '../project.js';

const coreRules = ['behaviors-spelling', 'databind-with-unknown-property', 'databinding-calls-must-be-functions', 'element-before-dom-module', 'unbalanced-polymer-delimiters', 'validate-element-name', 'undefined-elements', 'style-into-template'];
const hybridRules = [...coreRules, 'dom-module-invalid-attrs', 'deprecated-shadow-dom-selectors', 'deprecated-css-custom-property-syntax', 'create-element-extension'];
const modernRules = [...hybridRules, 'call-super-in-callbacks'];
const ruleGroups = new Map([['polymer-1', coreRules], ['polymer-2', modernRules], ['polymer-2-hybrid', hybridRules], ['polymer-3', modernRules]]);
const supportedRules = new Set(modernRules);
const readyCallbacks = new Set(['ready', 'connectedCallback', 'disconnectedCallback', 'attributeChangedCallback']);
const primitiveTypes = new Map([['String', 'string'], ['Number', 'number'], ['Boolean', 'boolean'], ['Array', 'Array'], ['Object', 'Object']]);
const excluded = /(?:^|\/)(?:test|bower_components|node_modules)\//;
const reservedNames = new Set(['annotation-xml', 'color-profile', 'font-face', 'font-face-src', 'font-face-uri', 'font-face-format', 'font-face-name', 'missing-glyph']);
const invalidElementName = /^(?![a-z])|[A-Z\s:]/;
const behaviorNames = (definition) => (member(definition, 'behaviors')?.value?.elements ?? []).map((item) => item?.name).filter(Boolean);

function sourceRange(file, source, start, end) {
  const position = (offset) => {
    const lines = source.slice(0, offset).split('\n');
    return { line: lines.length - 1, column: lines.at(-1).length };
  };
  return { file, start: position(start), end: position(end) };
}

function propertiesFor(item, declarations, file, source) {
  return declarations.filter(memberName).map((property) => {
    const declaredType = member(property.value, 'type')?.value?.name ?? property.value?.name;
    const value = member(property.value, 'value')?.value;
    const inferred = primitiveTypes.get(declaredType);
    return {
      name: memberName(property), description: '', privacy: 'public', type: inferred ? inferred + ' | null | undefined' : '?',
      sourceRange: sourceRange(file, source, item.offset + property.start, item.offset + property.end),
      ...(value ? { defaultValue: item.code.slice(value.start, value.end) } : {}),
      metadata: declaredType ? { polymer: {
        attributeType: declaredType,
        ...Object.fromEntries(['notify', 'readOnly', 'reflectToAttribute'].filter((key) => member(property.value, key)?.value?.value === true).map((key) => [key, true])),
      } } : {},
    };
  });
}

function* cssIssues(source, active) {
  const code = source.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, (token) => ' '.repeat(token.length));
  if (active.has('deprecated-shadow-dom-selectors')) {
    for (const rule of code.matchAll(/[^{};]+(?=\{)/g)) {
      for (const match of rule[0].matchAll(/\/deep\/|>>>|::shadow/g)) {
        yield { code: 'deprecated-shadow-dom-selectors', message: `Selector Shadow DOM obsoleto: ${match[0]}`, start: rule.index + match.index, length: match[0].length };
      }
    }
  }
  if (active.has('deprecated-css-custom-property-syntax')) {
    for (const match of code.matchAll(/@apply\s*\(\s*(--[\w-]+)\s*\)(?=\s*[;}])/g)) {
      yield { code: 'at-apply-with-parens', message: '@apply acepta el nombre de la propiedad sin paréntesis', start: match.index, length: match[0].length, replacement: '@apply ' + match[1], severity: 0 };
    }
    for (const match of code.matchAll(/\bvar\(\s*(--[\w-]+)\s*,\s*(--[\w-]+)\s*\)/g)) {
      yield { code: 'invalid-second-arg-to-var-expression', message: 'Envuelve la propiedad de respaldo en var()', start: match.index, length: match[0].length, replacement: `var(${match[1]}, var(${match[2]}))` };
    }
  }
}

export async function semanticAnalysis(directory, { mode = 'analyze', input, rules, fix = false, edits = [] } = {}) {
  const project = await loadProject(directory);
  const files = await projectSources(project, input ?? project.config.sources ?? ['*.html', '*.js', 'src/**/*'], !input);
  const selected = mode === 'lint' ? (rules ?? project.config.lint?.rules ?? ['polymer-1']) : [];
  for (const rule of selected) if (!ruleGroups.has(rule) && !supportedRules.has(rule)) throw new Error(`Regla desconocida: ${rule}`);
  const active = new Set(selected.flatMap((rule) => ruleGroups.get(rule) ?? [rule]));
  if (edits.length) throw new Error('Este motor aplica las correcciones disponibles mediante --fix');
  const graph = await analyzeProject(project, files);
  const records = [];
  const elements = [];
  const behaviors = new Map();
  const warnings = [];
  const changed = [];
  const ignored = new Set(project.config.lint?.ignoreWarnings ?? []);
  const ignoredFiles = new Set(await projectSources(project, project.config.lint?.filesToIgnore ?? [], false));
  function warning(file, code, message, fixable = false, severity = 1, range = null) {
    if (ignored.has(code) || ignoredFiles.has(file)) return false;
    warnings.push({ code, message, severity, file, range, fixable });
    return true;
  }
  for (const error of graph.errors) warning(error.file, 'could-not-analyze', error.message, false, 0);
  for (const file of graph.files.values()) {
    if (!file.bytes || !['html', 'htm', 'js', 'mjs', 'css'].includes(file.kind)) continue;
    const source = file.bytes.toString('utf8');
    const record = file.kind === 'css' ? { components: [], behaviors: [], scripts: [], nodes: [] } : inspectComponents(source, ['html', 'htm'].includes(file.kind));
    records.push({ ...record, path: file.path, source, kind: file.kind });
    for (const item of record.behaviors) behaviors.set(item.name, {
      name: item.name, path: file.path, description: '', properties: propertiesFor(item, member(item.definition, 'properties')?.value?.properties ?? [], file.path, source),
    });
  }
  const known = new Set(records.flatMap(({ components }) => components.map(({ name }) => name)));
  for (const record of records) {
    const { path, components, nodes } = record;
    if (excluded.test(path)) continue;
    for (const item of components) {
      const declared = propertiesFor(item, declaredProperties(item), path, record.source);
      const inherited = behaviorNames(item.definition).flatMap((name) => (behaviors.get(name)?.properties ?? []).map((property) => ({ ...property, inheritedFrom: name })));
      const properties = [...new Map([...inherited, ...declared].map((property) => [property.name, property])).values()];
      const methods = [];
      const staticMethods = [];
      for (const method of item.methods) {
        const name = memberName(method);
        if (!name || !(method.type.endsWith('Method') || method.value?.type === 'FunctionExpression')) continue;
        if (method.static && method.kind === 'get' && ['is', 'properties', 'template'].includes(name)) continue;
        (method.static ? staticMethods : methods).push({
          name, description: '', privacy: 'public', metadata: {},
          sourceRange: sourceRange(path, record.source, item.offset + method.start, item.offset + method.end),
          params: (method.params ?? method.value?.params ?? []).map((parameter) => ({ name: parameter.name ?? '' })),
        });
      }
      const attributes = properties.map((property) => ({
        name: property.name.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase()),
        description: property.description, sourceRange: property.sourceRange, type: property.type,
        ...(property.inheritedFrom ? { inheritedFrom: property.inheritedFrom } : {}),
      }));
      const superclass = item.definition.superClass;
      const range = sourceRange(path, record.source, item.offset + item.definition.start, item.offset + item.definition.end);
      const events = properties.flatMap((property, index) => property.metadata.polymer?.notify
        ? [{ name: attributes[index].name + '-changed', description: '', metadata: {} }]
        : []);
      const slots = item.template ? [...walk(item.template)].filter(({ node }) => node.tagName === 'slot').map(({ node }) => ({
        name: attr(node, 'name') ?? '', range: sourceRange(path, record.source, node.sourceCodeLocation.startOffset, node.sourceCodeLocation.endOffset),
      })) : [];
      elements.push({ tagname: item.name, path, description: '', summary: '', privacy: 'public', superclass: superclass ? item.code.slice(superclass.start, superclass.end) : 'HTMLElement', sourceRange: range, properties, methods, staticMethods, demos: [], metadata: {}, attributes, events, slots });
      if (mode !== 'lint') continue;
      if (active.has('validate-element-name') && (!item.name.includes('-') || invalidElementName.test(item.name) || reservedNames.has(item.name))) {
        warning(path, 'invalid-element-name', `Nombre de elemento inválido: ${item.name}`, false, 0, range);
      }
      if (active.has('behaviors-spelling') && member(item.definition, 'behaviours')) {
        warning(path, 'behaviors-spelling', 'Usa behaviors en lugar de behaviours', false, 1, range);
      }
      const functionNames = new Set([...methods.map(({ name }) => name), ...properties.filter(({ type }) => type === '?').map(({ name }) => name)]);
      function checkCall(expression, range) {
        if (!active.has('databinding-calls-must-be-functions') || typeof expression !== 'string') return;
        const call = /^\s*!?([a-zA-Z_$][\w$]*)\s*\(/.exec(expression);
        if (call && !functionNames.has(call[1])) warning(path, 'databinding-calls-must-be-functions', `${call[1]} no es un método conocido de ${item.name}`, false, 1, range);
      }
      for (const property of declaredProperties(item)) {
        for (const key of ['computed', 'observer']) {
          const expression = member(property.value, key)?.value;
          if (expression?.type === 'StringLiteral') checkCall(key === 'observer' && !expression.value.includes('(') ? expression.value + '()' : expression.value,
            sourceRange(path, record.source, item.offset + expression.start, item.offset + expression.end));
        }
      }
      const observers = member(item.definition, 'observers')?.value;
      for (const observer of observers?.elements ?? []) {
        if (observer?.type === 'StringLiteral') checkCall(observer.value, sourceRange(path, record.source, item.offset + observer.start, item.offset + observer.end));
      }
      if (active.has('call-super-in-callbacks') && superclass && item.version === 2) {
        for (const method of item.methods) {
          const name = memberName(method);
          const constructor = method.kind === 'constructor';
          if (!constructor && (!readyCallbacks.has(name) || method.static || item.code.slice(superclass.start, superclass.end) !== 'Polymer.Element')) continue;
          const callsSuper = [...syntax(method.body)].some((node) => node.type === 'CallExpression' && (constructor
            ? node.callee.type === 'Super'
            : node.callee.type === 'MemberExpression' && node.callee.object.type === 'Super' && (node.callee.property.name ?? node.callee.property.value) === name));
          if (!callsSuper) warning(path, constructor ? 'call-super-in-constructor' : 'call-super-in-callbacks', `Falta ${constructor ? 'super()' : `super.${name}()`}`, false, constructor ? 0 : 1,
            sourceRange(path, record.source, item.offset + method.key.start, item.offset + method.key.end));
        }
      }
      const moduleStart = item.template?.parentNode?.sourceCodeLocation?.startOffset;
      if (active.has('element-before-dom-module') && moduleStart !== undefined && item.offset + item.definition.start < moduleStart) {
        warning(path, 'element-before-dom-module', 'Registra el elemento después de declarar su dom-module', false, 0, range);
      }
      if (!item.template) continue;
      const names = new Set([...properties.map(({ name }) => name), ...methods.map(({ name }) => name), 'item', 'index']);
      for (const { node } of walk(item.template)) {
        const values = [node.value ?? '', ...(node.attrs ?? []).map(({ value }) => value)];
        const location = node.sourceCodeLocation;
        const range = location ? sourceRange(path, record.source, location.startOffset, location.endOffset) : null;
        for (const value of values) {
          if (active.has('unbalanced-polymer-delimiters') && /\{\{[^{}]*\}(?!\})|\[\[[^\[\]]*\](?!\])|(?<!\{)\{[^{}]*\}\}|(?<!\[)\[[^\[\]]*\]\]/.test(value)) {
            warning(path, 'unbalanced-delimiters', `Delimitadores de binding inválidos: ${value}`, false, 0, range);
          }
          for (const expression of value.matchAll(/\[\[([\s\S]*?)\]\]|\{\{([\s\S]*?)\}\}/g)) checkCall(expression[1] ?? expression[2], range);
          if (!active.has('databind-with-unknown-property')) continue;
          for (const match of value.matchAll(/(?:\[\[|\{\{)\s*!?([a-zA-Z_$][\w$]*)/g)) {
            if (!names.has(match[1]) && !/^(true|false|null|undefined)$/.test(match[1])) warning(path, 'databind-with-unknown-property', `Propiedad desconocida: ${match[1]}`, false, 1, range);
          }
        }
      }
    }
    if (mode !== 'lint') continue;
    const replacements = [];
    function checkCss(start, end) {
      for (const issue of cssIssues(record.source.slice(start, end), active)) {
        const startOffset = start + issue.start;
        const endOffset = startOffset + issue.length;
        const fixable = issue.replacement !== undefined;
        if (warning(path, issue.code, issue.message, fixable, issue.severity ?? 1, sourceRange(path, record.source, startOffset, endOffset)) && fix && fixable) {
          replacements.push({ startOffset, endOffset, text: issue.replacement });
        }
      }
    }
    if (record.kind === 'css') checkCss(0, record.source.length);
    for (const { node } of nodes) {
      if (node.tagName === 'style' && node.sourceCodeLocation?.endTag) checkCss(node.sourceCodeLocation.startTag.endOffset, node.sourceCodeLocation.endTag.startOffset);
    }
    if (active.has('create-element-extension')) {
      for (const script of record.scripts) {
        for (const node of syntax(script.program)) {
          if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression' || node.callee.object.name !== 'document' ||
              node.callee.computed || node.callee.property.name !== 'createElement') continue;
          const options = node.arguments[1];
          const code = options?.type === 'StringLiteral' ? 'create-element-string-extension'
            : member(options, 'is') ? 'create-element-is-property-extension' : undefined;
          if (code) warning(path, code, 'Polymer 2 no admite extensiones de elementos nativos', false, 1,
            sourceRange(path, record.source, script.offset + options.start, script.offset + options.end));
        }
      }
    }
    for (const { node } of nodes) {
      if (active.has('undefined-elements') && /^[\w]+-/.test(node.tagName ?? '') && !known.has(node.tagName) &&
          !['dom-module', 'dom-bind', 'dom-if', 'dom-repeat', 'array-selector', 'custom-style'].includes(node.tagName)) warning(path, 'undefined-elements', `Elemento sin definición: ${node.tagName}`);
      if (node.tagName !== 'dom-module') continue;
      if (active.has('dom-module-invalid-attrs')) {
        const invalid = ['name', 'is'].filter((name) => node.sourceCodeLocation?.attrs?.[name]);
        const fixable = invalid.length === 1 && attr(node, 'id') === undefined;
        for (const name of invalid) {
          const startOffset = node.sourceCodeLocation.attrs[name].startOffset;
          const endOffset = startOffset + name.length;
          if (warning(path, 'dom-module-invalid-attrs', `Usa id en lugar de ${name} en dom-module`, fixable, 1, sourceRange(path, record.source, startOffset, endOffset)) && fix && fixable) {
            replacements.push({ startOffset, endOffset, text: 'id' });
          }
        }
      }
      if (!active.has('style-into-template')) continue;
      const template = node.childNodes.find((child) => child.tagName === 'template');
      const styles = node.childNodes.filter((child) => child.tagName === 'style' && child.sourceCodeLocation);
      if (!template?.sourceCodeLocation?.startTag || !styles.length) continue;
      if (warning(path, 'style-into-template', 'Mueve los estilos al interior de la plantilla', true) && fix) {
        const offset = template.sourceCodeLocation.startTag.endOffset;
        const moved = styles.map(({ sourceCodeLocation: { startOffset, endOffset } }) => {
          const nested = replacements.filter((edit) => edit.startOffset >= startOffset && edit.endOffset <= endOffset);
          let style = record.source.slice(startOffset, endOffset);
          for (const edit of nested.sort((a, b) => b.startOffset - a.startOffset)) {
            style = style.slice(0, edit.startOffset - startOffset) + edit.text + style.slice(edit.endOffset - startOffset);
            replacements.splice(replacements.indexOf(edit), 1);
          }
          replacements.push({ startOffset, endOffset, text: '' });
          return style;
        });
        replacements.push({ startOffset: offset, endOffset: offset, text: moved.join('') });
      }
    }
    if (replacements.length) {
      const file = await safeFile(project.root, path);
      if (await readFile(file, 'utf8') !== record.source) throw new Error(`El archivo cambió durante el análisis: ${path}`);
      let content = record.source;
      for (const replacement of replacements.sort((a, b) => b.startOffset - a.startOffset || b.endOffset - a.endOffset)) {
        content = content.slice(0, replacement.startOffset) + replacement.text + content.slice(replacement.endOffset);
      }
      await writeFile(file, content);
      changed.push(path);
    }
  }
  if (changed.length) return { ...await semanticAnalysis(directory, { mode, input, rules }), changed };
  const metadata = mode === 'analyze' ? { schema_version: '1.0.0', elements, metadata: { polymer: { behaviors: [...behaviors.values()].filter(({ path }) => !excluded.test(path)) } } } : undefined;
  return { metadata, warnings, changed, incompatibleEdits: 0 };
}
