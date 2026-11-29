import { open, readFile, realpath, unlink } from 'node:fs/promises';
import { basename, dirname, extname, relative, resolve } from 'node:path';
import { parseExpression } from '@babel/parser';
import { attr, cssUrlMatches, externalUrl, isImport, parse, parseFragment, replaceNode, serialize, setAttr, text, walk } from '../html.js';
import { declaredProperties, inspectComponents, member, memberName, returned, syntax } from '../component.js';
import { resolveReference } from '../graph.js';
import { inside, loadProject, projectPath, safeFile, slash } from '../project.js';

const identifier = /^[a-zA-Z_$][\w$]*$/;
const pathExpression = /^[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*$/;
const binding = /\[\[([\s\S]*?)\]\]|\{\{([\s\S]*?)\}\}/g;
const wholeBinding = /^(?:\[\[([\s\S]*?)\]\]|\{\{([\s\S]*?)\}\})$/;
const reservedMembers = new Set(['is', 'properties', 'template', 'constructor', 'render', 'styles', '__proto__', 'update', 'updated', 'firstUpdated', 'willUpdate', 'renderRoot', 'createRenderRoot', 'requestUpdate', 'updateComplete']);
const legacyMethods = new Set(['ready', 'created', 'attached', 'detached', 'attributeChanged', 'connectedCallback', 'disconnectedCallback', 'attributeChangedCallback']);
const booleanAttributes = new Set(['checked', 'disabled', 'hidden', 'multiple', 'open', 'readonly', 'required', 'selected']);
const polymerImport = /^(?:\.\.?\/)*(?:bower_components\/)?polymer\/(?:polymer(?:-element)?|lib\/elements\/dom-(?:if|repeat))\.html$/;
const escapeTemplate = (source) => source.replaceAll('\\', '\\\\').replaceAll('`', '\\`').replaceAll('${', '\\${');

const retainedConditionSource = `const retainWhen = directive(class extends Directive {
  stamped = false;
  hidden = [];

  render(visible, template) {
    return visible ? template() : nothing;
  }

  update(part, [visible, template]) {
    if (visible) {
      for (const restore of this.hidden) restore();
      this.hidden = [];
      this.stamped = true;
      return template();
    }
    if (!this.stamped) return nothing;
    if (!this.hidden.length) {
      for (let node = part.startNode.nextSibling; node && node !== part.endNode; node = node.nextSibling) {
        if (node.nodeType === 3) {
          const text = node.data;
          node.data = '';
          const target = node;
          this.hidden.push(() => { target.data = text; });
        } else if (node.nodeType === 1 && node.style) {
          const { style } = node;
          const display = style.getPropertyValue('display');
          const priority = style.getPropertyPriority('display');
          style.setProperty('display', 'none', 'important');
          this.hidden.push(() => {
            if (display) style.setProperty('display', display, priority);
            else style.removeProperty('display');
          });
        }
      }
    }
    return noChange;
  }
});

`;

function migrationDiagnostics(root, file, source) {
  const issues = [];
  const seen = new Set();
  return {
    issues,
    add(message, node, filename = file, offset = 0) {
      const location = node?.sourceCodeLocation;
      const prefix = filename === file && Number.isInteger(node?.start) ? source.slice(0, offset + node.start) : undefined;
      const lines = prefix?.split(/\r\n|\r|\n/);
      const line = location?.startLine ?? lines?.length ?? 1;
      const column = location?.startCol ?? (lines ? lines.at(-1).length + 1 : 1);
      const path = slash(relative(root, filename));
      const key = JSON.stringify([path, line, column, message]);
      if (!seen.has(key)) {
        seen.add(key);
        issues.push({ file: path, line, column, severity: 'error', message });
      }
    },
  };
}

function moduleStyles(sources, targetDirectory, targetFile, stylesheet, unsupported) {
  const modules = new Map();
  for (const { nodes, directory, filename } of sources) {
    for (const { node } of nodes) {
      if (node.tagName !== 'dom-module' || !attr(node, 'id')) continue;
      const name = attr(node, 'id');
      const styles = node.childNodes.flatMap((child) => child.tagName === 'template' ? child.content.childNodes : [child]).filter((child) => child.tagName === 'style');
      if (styles.length && modules.has(name)) unsupported.add(`módulo de estilo duplicado: ${name}`, node, filename);
      if (styles.length) modules.set(name, { styles, directory, filename, assetpath: attr(node, 'assetpath') });
    }
  }
  function read(node, directory = targetDirectory, stack = [], filename = targetFile) {
    const blocks = [];
    for (const name of (attr(node, 'include') ?? '').trim().split(/\s+/).filter(Boolean)) {
      const module = modules.get(name);
      if (stack.includes(name) || !module) {
        unsupported.add(`estilo compartido ausente o cíclico: ${name}`, node, filename);
        continue;
      }
      if (module.assetpath) unsupported.add(`assetpath explícito en módulo de estilo: ${name}`, module.styles[0], module.filename);
      for (const style of module.styles) blocks.push(read(style, module.directory, [...stack, name], module.filename));
    }
    if (node.attrs.some(({ name }) => !['include', 'type'].includes(name)) || !['', 'text/css'].includes(attr(node, 'type') ?? '')) unsupported.add('atributos no compatibles en <style>', node, filename);
    const css = text(node);
    const masked = (token) => token.replace(/[^\r\n]/g, ' ');
    const uncommented = css.replace(/\/\*[\s\S]*?\*\//g, masked);
    const activeCss = uncommented.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, masked);
    function at(index) {
      const start = node.sourceCodeLocation?.startTag;
      if (!start) return node;
      const lines = css.slice(0, index).split(/\r\n|\r|\n/);
      return { sourceCodeLocation: {
        startLine: start.endLine + lines.length - 1,
        startCol: lines.length === 1 ? start.endCol + lines[0].length : lines.at(-1).length + 1,
      } };
    }
    for (const binding of uncommented.matchAll(/\[\[|\{\{/g)) unsupported.add('estilo con bindings dinámicos', at(binding.index), filename);
    for (const obsolete of activeCss.matchAll(/@(?:apply|import)\b|\/deep\/|>>>|::shadow/g)) {
      unsupported.add(`sintaxis CSS que requiere adaptación: ${obsolete[0]}`, at(obsolete.index), filename);
    }
    if (!stylesheet) {
      for (const { value, index, imported } of cssUrlMatches(css)) {
        if (!imported && !externalUrl(value) && !value.startsWith('/')) unsupported.add('URLs relativas en estilos: usa --style css o --style scss', at(index), filename);
      }
    }
    let normalized = css;
    const replacements = [...activeCss.matchAll(/\bvar\(\s*(--[\w-]+)\s*,\s*(--[\w-]+)\s*\)|::content\s*>\s*([\w.#-]+)(?=\s*[,\{])/g)];
    const projection = new Set(replacements.filter((match) => match[3]).map((match) => match.index));
    for (const selector of activeCss.matchAll(/::content\b/g)) {
      if (!projection.has(selector.index)) unsupported.add('reescribe ::content según los slots del componente', at(selector.index), filename);
    }
    for (const match of replacements.reverse()) {
      const replacement = match[3] ? `::slotted(${match[3]})` : `var(${match[1]}, var(${match[2]}))`;
      normalized = normalized.slice(0, match.index) + replacement + normalized.slice(match.index + match[0].length);
    }
    blocks.push(rebaseStyle(normalized, directory, targetDirectory));
    return blocks.join('\n');
  }
  return read;
}

function convertTemplate(template, unsupported, readStyle, adjacentStyles, assetBinding, hostProperties) {
  if (!template) { unsupported.add('se necesita un <template> estático en el dom-module'); return {}; }
  const interpolations = [];
  const style = adjacentStyles.map((node) => readStyle(node));
  const marker = '__POLYMER_LIT_EXPRESSION_';
  if (serialize(template).includes(marker)) unsupported.add('el contenido incluye un marcador reservado');
  let loop = 0;
  function propertyReference(name, locals, location) {
    if (locals.has(name)) return locals.get(name);
    if (!hostProperties.has(name)) hostProperties.set(name, location);
    return 'this.' + name;
  }
  function readBinding(node, locals, location, allowCall = true) {
    if (node.type === 'Identifier') {
      if (node.name === 'undefined') return 'undefined';
      return propertyReference(node.name, locals, location);
    }
    if (['StringLiteral', 'NumericLiteral', 'BooleanLiteral', 'NullLiteral'].includes(node.type)) return JSON.stringify(node.value ?? null);
    if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') {
      const receiver = readBinding(node.object, locals, location, false);
      if (receiver) return receiver + '?.' + node.property.name;
    }
    if (node.type === 'UnaryExpression' && ['!', '-'].includes(node.operator)) {
      const operand = readBinding(node.argument, locals, location, allowCall);
      if (operand) return node.operator + '(' + operand + ')';
    }
    if (allowCall && node.type === 'CallExpression' && node.callee.type === 'Identifier' && !locals.has(node.callee.name)) {
      const arguments_ = node.arguments.map((argument) => readBinding(argument, locals, location, false));
      if (arguments_.every(Boolean)) return 'this.' + node.callee.name + '(' + arguments_.join(', ') + ')';
    }
    return undefined;
  }
  function expressionFor(expression, locals, node) {
    const path = expression.replace(/^!/, '');
    if (pathExpression.test(path) && !/^(?:true|false|null|undefined)$/.test(path)) {
      const [name, ...rest] = path.split('.');
      return (expression.startsWith('!') ? '!' : '') + [propertyReference(name, locals, node), ...rest].join('?.');
    }
    try {
      const value = readBinding(parseExpression(expression), locals, node);
      if (value !== undefined) return value;
    } catch { /* Report the original binding below. */ }
    unsupported.add(`binding complejo: ${expression}`, node);
    return 'undefined';
  }
  function interpolate(value, locals, node) {
    const result = value.replace(binding, (_, oneWay, twoWay) => {
      const expression = (oneWay ?? twoWay).trim();
      if (twoWay !== undefined) unsupported.add(`binding bidireccional: ${expression}`, node);
      return mark(expressionFor(expression, locals, node));
    });
    if (/\[\[|\{\{/.test(result)) unsupported.add('binding sin cerrar', node);
    return result;
  }
  function mark(expression) { return marker + (interpolations.push(expression) - 1) + '__'; }
  function bindNativeInput(node, attribute, locals) {
    const match = /^\{\{\s*([a-zA-Z_$][\w$]*)\s*::\s*(input|change)\s*\}\}$/.exec(attribute.value);
    if (!match) return false;
    const [, name, event] = match;
    const property = attribute.name;
    const supportsValue = property === 'value' && ['input', 'textarea', 'select'].includes(node.tagName) && attr(node, 'type') !== 'file';
    const supportsChecked = property === 'checked' && node.tagName === 'input' && ['checkbox', 'radio'].includes(attr(node, 'type'));
    if ((!supportsValue && !supportsChecked) || locals.has(name) || attr(node, 'on-' + event) !== undefined || attr(node, '@' + event) !== undefined) return false;
    attribute.name = '.' + property;
    attribute.value = mark(propertyReference(name, locals, node));
    setAttr(node, '@' + event, mark('(event) => { this.' + name + ' = event.currentTarget.' + property + '; }'));
    return true;
  }
  const expand = (node) => escapeTemplate(serialize(node)).replace(new RegExp(marker + '(\\d+)__', 'g'), (_, index) => '${' + interpolations[index] + '}');
  function templateBinding(node, attribute, locals) {
    const value = wholeBinding.exec(attr(node, attribute) ?? '');
    if (!value) { unsupported.add(`binding de ${attribute} obligatorio`, node); return 'undefined'; }
    return expressionFor((value[1] ?? value[2]).trim(), locals, node);
  }
  function renderControl(node, control, locals) {
    const nested = node.tagName === 'template' ? node : node.childNodes.find((child) => child.tagName === 'template');
    if (!nested || node !== nested && node.childNodes.some((child) => child !== nested && (child.nodeName !== '#text' || child.value.trim()))) {
      unsupported.add(`contenido de ${control}`, node);
      return 'undefined';
    }
    const allowed = control === 'dom-if' ? ['if', 'restamp'] : ['items', 'as', 'index-as', 'data-lit-key'];
    if (node.attrs.some(({ name }) => !allowed.includes(name) && !(node === nested && name === 'is')) || node !== nested && nested.attrs.length) unsupported.add(`opciones de ${control}`, node);
    if (control === 'dom-if') {
      const restamp = attr(node, 'restamp');
      if (restamp !== undefined && /\[\[|\{\{/.test(restamp)) unsupported.add('restamp dinámico', node);
      if (restamp === undefined && [...walk(nested.content)].some(({ node }) => ['slot', 'content'].includes(node.tagName))) {
        unsupported.add('dom-if sin restamp con proyección de contenido', node);
      }
      visit(nested.content, locals);
      const condition = templateBinding(node, 'if', locals);
      const content = 'html`' + expand(nested) + '`';
      if (restamp !== undefined) return condition + ' ? ' + content + ' : nothing';
      usesRetainedCondition = true;
      return 'retainWhen(' + condition + ', () => ' + content + ')';
    }
    const item = attr(node, 'as') ?? 'item';
    const index = attr(node, 'index-as') ?? 'index';
    if (!identifier.test(item) || !identifier.test(index) || item === index) unsupported.add('alias de dom-repeat', node);
    const id = loop++;
    const itemParam = 'item' + id;
    const indexParam = 'index' + id;
    const scope = new Map([...locals, [item, itemParam], [index, indexParam]]);
    visit(nested.content, scope);
    const items = '(' + templateBinding(node, 'items', locals) + ' ?? [])';
    const render = '(' + itemParam + ', ' + indexParam + ') => html`' + expand(nested) + '`';
    const key = attr(node, 'data-lit-key');
    if (key === undefined) return items + '.map(' + render + ')';
    if (!pathExpression.test(key)) {
      unsupported.add('data-lit-key debe ser una ruta de propiedad relativa al ítem', node);
      return 'undefined';
    }
    usesKeyedRepeat = true;
    return 'repeat(' + items + ', (' + itemParam + ') => ' + itemParam + '?.' + key.split('.').join('?.') + ', ' + render + ')';
  }
  let usesNothing = false;
  let usesRetainedCondition = false;
  let usesKeyedRepeat = false;
  function visit(container, locals) {
    for (const node of [...(container.childNodes ?? [])]) {
      const tag = node.tagName;
      const control = tag === 'template' ? attr(node, 'is') : tag;
      if (control === 'dom-if' || control === 'dom-repeat') {
        if (control === 'dom-if') usesNothing = true;
        replaceNode(node, [{ nodeName: '#text', value: mark(renderControl(node, control, locals)) }]);
        continue;
      }
      if (['template', 'script', 'custom-style', 'shadow'].includes(tag)) unsupported.add(`plantilla con <${tag}>`, node);
      if (tag === 'content') {
        const selector = attr(node, 'select');
        const slot = /^\[slot\s*=\s*["']?([\w-]+)["']?\]$/.exec(selector ?? '');
        if (selector && !slot) unsupported.add(`proyección de contenido requiere asignar slots: ${selector}`, node);
        node.tagName = node.nodeName = 'slot';
        node.attrs = node.attrs.filter(({ name }) => name !== 'select');
        if (slot) setAttr(node, 'name', slot[1]);
      }
      if (tag === 'style') {
        if (node.parentNode !== template.content) unsupported.add('estilo dentro de una plantilla condicional o anidada', node);
        style.push(readStyle(node));
        replaceNode(node, []);
        continue;
      }
      if (node.nodeName === '#text') node.value = interpolate(node.value, locals, node);
      for (const attribute of [...(node.attrs ?? [])]) {
        const attributeNode = node.sourceCodeLocation?.attrs?.[attribute.name]
          ? { sourceCodeLocation: node.sourceCodeLocation.attrs[attribute.name] } : node;
        if (attribute.name.startsWith('on-')) {
          const event = attribute.name.slice(3);
          if (!identifier.test(attribute.value) || ['tap', 'track', 'down', 'up'].includes(event)) unsupported.add(`evento Polymer: ${event}`, attributeNode);
          attribute.name = '@' + event;
          attribute.value = mark('this.' + attribute.value);
        } else if (/\[\[|\{\{/.test(attribute.value) && !bindNativeInput(node, attribute, locals)) {
          const value = interpolate(attribute.value, locals, attributeNode);
          if (attribute.name.endsWith('$')) {
            const name = attribute.name.slice(0, -1);
            attribute.name = (booleanAttributes.has(name) && wholeBinding.test(attribute.value) ? '?' : '') + name;
          }
          else if (value.startsWith(marker) && new RegExp('^' + marker + '\\d+__$').test(value) && !/^(?:aria-|data-)/.test(attribute.name)) {
            attribute.name = '.' + attribute.name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
          } else if (!attribute.name.startsWith('aria-') && !attribute.name.startsWith('data-')) unsupported.add(`binding de atributo requiere sufijo $: ${attribute.name}`, attributeNode);
          attribute.value = value;
        } else if (
          (attribute.name === 'src' && ['img', 'source', 'audio', 'video', 'track', 'embed'].includes(tag)) ||
          (attribute.name === 'poster' && tag === 'video')
        ) {
          const resource = assetBinding(attribute.value);
          if (resource) attribute.value = mark(resource);
        }
      }
      visit(node, locals);
    }
  }
  visit(template.content, new Map());
  return { markup: expand(template), style: style.join('\n').trim(), usesNothing, usesRetainedCondition, usesKeyedRepeat, usesRepeat: loop > 0 };
}

function convert(source, filename, outputDirectory, stylesheet, sharedStyles, diagnostics) {
  const { components, nodes, errors, scripts } = inspectComponents(source, /\.html?$/i.test(filename));
  for (const error of errors) diagnostics.add(error.message, { start: error.offset });
  if (components.length !== 1) {
    diagnostics.add('El archivo debe declarar exactamente un componente Polymer');
    return {};
  }
  const item = components[0];
  const unsupported = { add(message, node = item.definition) { diagnostics.add(message, node, filename, item.offset); } };
  const slice = (node) => item.code.slice(node.start, node.end);
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(item.name)) unsupported.add('nombre de elemento no soportado');
  for (const { node } of nodes) {
    if (node.tagName === 'script' && attr(node, 'src')) unsupported.add(`script externo: ${attr(node, 'src')}`, node);
    if (node.tagName === 'style' && !['#document-fragment', 'dom-module'].includes(node.parentNode?.nodeName)) unsupported.add('estilos globales fuera de un dom-module', node);
  }
  if (scripts.length !== 1) unsupported.add('el componente debe contener un solo bloque JavaScript');
  const registration = item.program.body.at(-1);
  const templateGetter = item.version === 2 ? item.methods.find((method) => method.static && memberName(method) === 'template') : undefined;
  let template = item.template;
  if (templateGetter) {
    const value = returned(templateGetter);
    if (value?.type !== 'TaggedTemplateExpression' || value.tag.type !== 'MemberExpression' || value.tag.computed ||
        value.tag.object.name !== 'Polymer' || value.tag.property.name !== 'html' || value.quasi.expressions.length ||
        value.quasi.quasis[0].value.cooked === null) unsupported.add('getter template dinámico');
    else {
      const quasi = value.quasi.quasis[0];
      template = parseFragment('<template>' + quasi.value.cooked + '</template>', { sourceCodeLocationInfo: true }).childNodes[0];
      function locate(location) {
        if (!location) return;
        const within = quasi.value.raw === quasi.value.cooked ? Math.max(0, location.startOffset - '<template>'.length) : 0;
        const lines = source.slice(0, item.offset + quasi.start + within).split(/\r\n|\r|\n/);
        location.startLine = lines.length;
        location.startCol = lines.at(-1).length + 1;
        if (Number.isInteger(location.endOffset)) {
          const end = quasi.value.raw === quasi.value.cooked ? Math.max(0, location.endOffset - '<template>'.length) : 0;
          const endLines = source.slice(0, item.offset + quasi.start + end).split(/\r\n|\r|\n/);
          location.endLine = endLines.length;
          location.endCol = endLines.at(-1).length + 1;
        }
      }
      for (const { node } of walk(template)) {
        const location = node.sourceCodeLocation;
        locate(location);
        locate(location?.startTag);
        for (const attribute of Object.values(location?.attrs ?? {})) locate(attribute);
      }
    }
  }
  if (item.version === 1) {
    if (item.program.body.length !== 1 || registration?.expression?.arguments?.[0] !== item.definition) unsupported.add('el registro Polymer debe ser la única sentencia');
    for (const key of ['behaviors', 'observers', 'listeners', 'hostAttributes', 'extends']) {
      const option = member(item.definition, key);
      if (option) unsupported.add(key === 'observers' ? 'observers: comprueba el orden y la ejecución síncrona de los efectos' : key, option);
    }
  } else {
    if (!item.definition.superClass || slice(item.definition.superClass) !== 'Polymer.Element') unsupported.add('herencia distinta de Polymer.Element');
    if (item.program.body.length !== 2 || item.program.body[0] !== item.definition || registration?.expression?.callee?.property?.name !== 'define') unsupported.add('clase y registro deben ser las únicas sentencias');
    const tag = registration?.expression?.arguments?.[0];
    if (tag?.type !== 'StringLiteral' && !(tag?.type === 'MemberExpression' && !tag.computed && tag.object.name === item.definition.id?.name && tag.property.name === 'is')) unsupported.add('nombre de registro dinámico');
  }
  const propertyDefinitions = [];
  const defaults = [];
  const names = new Set();
  const declared = declaredProperties(item);
  const originalProperties = item.version === 1 ? member(item.definition, 'properties')?.value
    : returned(item.methods.find((method) => method.static && memberName(method) === 'properties'));
  if (item.methods.some((method) => memberName(method) === 'properties') && originalProperties?.type !== 'ObjectExpression') unsupported.add('declaración dinámica de propiedades');
  for (const property of declared) {
    const name = memberName(property);
    if (!identifier.test(name ?? '') || reservedMembers.has(name)) { unsupported.add('nombre de propiedad no soportado', property); continue; }
    names.add(name);
    const value = property.value;
    const typeOption = member(value, 'type')?.value;
    const type = value?.name ?? typeOption?.name;
    if (typeOption && typeOption.type !== 'Identifier') unsupported.add(`tipo dinámico: ${name}`, property);
    if (type && !['String', 'Number', 'Boolean', 'Object', 'Array'].includes(type)) unsupported.add(`tipo de propiedad: ${name}`, property);
    if (value?.type !== 'Identifier' && value?.type !== 'ObjectExpression') unsupported.add(`definición de propiedad: ${name}`, property);
    for (const option of value?.properties ?? []) {
      const key = memberName(option);
      if (['type', 'value', 'reflectToAttribute'].includes(key)) continue;
      const behavior = key === 'notify' ? 'comprueba cuándo se emite el evento -changed'
        : key === 'computed' ? 'comprueba el orden de recálculo y los lectores síncronos'
        : key === 'observer' ? 'comprueba los efectos síncronos y sus valores anterior y nuevo'
        : 'requiere adaptación manual';
      unsupported.add(`propiedad ${name}, opción ${key ?? option.type}: ${behavior}`, option);
    }
    const options = [type && `type: ${type}`, `attribute: ${JSON.stringify(name.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase()))}`].filter(Boolean);
    const reflect = member(value, 'reflectToAttribute')?.value;
    if (reflect?.type === 'BooleanLiteral' && reflect.value) options.push('reflect: true');
    else if (reflect && reflect.type !== 'BooleanLiteral') unsupported.add(`reflexión dinámica: ${name}`, property);
    propertyDefinitions.push(`    ${name}: { ${options.join(', ')} }`);
    const valueOption = member(value, 'value');
    const initial = valueOption?.type === 'ObjectMethod' ? valueOption : valueOption?.value;
    if (initial) {
      if (['StringLiteral', 'NumericLiteral', 'BooleanLiteral', 'NullLiteral'].includes(initial.type)) defaults.push(`    this.${name} = ${slice(initial)};`);
      else if (['FunctionExpression', 'ArrowFunctionExpression', 'ObjectMethod'].includes(initial.type) &&
          (initial.type !== 'ObjectMethod' || initial.kind === 'method') && !initial.async && !initial.generator && initial.params.length === 0) {
        const factory = initial.type === 'ObjectMethod' ? 'function () ' + slice(initial.body) : slice(initial);
        defaults.push(`    this.${name} = (${factory}).call(this);`);
      } else unsupported.add(`valor inicial de ${name}`, property);
    }
  }
  const methods = [];
  const methodNames = new Set();
  for (const method of item.methods) {
    const name = memberName(method);
    if (method === templateGetter || item.version === 1 && ['is', 'properties'].includes(name) || item.version === 2 && method.static && name === 'properties') continue;
    if (item.version === 2 && method.static && name === 'is') {
      if (method.kind === 'get' && returned(method)?.type === 'StringLiteral') methods.push('  ' + slice(method));
      else unsupported.add('getter estático is dinámico', method);
      continue;
    }
    if (!identifier.test(name ?? '') || reservedMembers.has(name) || legacyMethods.has(name) || names.has(name) || method.static) {
      unsupported.add(method.static && name === 'observers' ? 'observers: comprueba el orden y la ejecución síncrona de los efectos' : `miembro: ${name ?? method.type}`, method);
      continue;
    }
    const fn = method.type.endsWith('Method') ? method : method.value;
    if (!fn || !['ObjectMethod', 'ClassMethod', 'FunctionExpression'].includes(fn.type) || fn.kind === 'get' || fn.kind === 'set') { unsupported.add(`miembro: ${name}`, method); continue; }
    methodNames.add(name);
    methods.push(`  ${fn.async ? 'async ' : ''}${fn.generator ? '*' : ''}${name}(${fn.params.map(slice).join(', ')}) ${slice(fn.body)}`);
  }
  const templateTag = returned(templateGetter)?.tag;
  for (const node of syntax(item.definition)) {
    if (node.type === 'Super' || node.type === 'Identifier' && node.name === 'Polymer' && node !== item.definition.superClass?.object && node !== templateTag?.object) unsupported.add('referencia al runtime Polymer', node);
    if (node.type === 'MemberExpression' && node.object.type === 'ThisExpression' &&
        (node.computed || ['$', '$$', 'fire', 'set', 'get', 'notifyPath', 'notifySplices', 'push', 'pop', 'splice', 'shift', 'unshift', 'async', 'debounce', 'importHref', 'resolveUrl', 'updateStyles', 'toggleClass', 'listen', 'unlisten'].includes(node.property.name))) unsupported.add('API del runtime Polymer en un método', node);
  }
  const adjacentStyles = item.template?.parentNode?.childNodes.filter((node) => node.tagName === 'style') ?? [];
  if (attr(item.template?.parentNode ?? {}, 'assetpath')) unsupported.add('assetpath explícito en dom-module');
  const directory = dirname(filename);
  const readStyle = moduleStyles([...sharedStyles, { nodes, directory, filename }], directory, filename, stylesheet, diagnostics);
  const assets = new Map();
  function assetBinding(value) {
    if (!value || value.startsWith('/') || externalUrl(value)) return undefined;
    const [, path, suffix] = /^([^?#]+)(.*)$/.exec(value) ?? [];
    if (!path) return undefined;
    const file = slash(relative(outputDirectory, resolve(directory, decodeURIComponent(path)))).split('/').map(encodeURIComponent).join('/');
    const specifier = (file.startsWith('../') ? '' : './') + file + '?url&no-inline';
    if (!assets.has(specifier)) assets.set(specifier, 'asset' + assets.size);
    return assets.get(specifier) + (suffix ? ' + ' + JSON.stringify(suffix) : '');
  }
  const hostProperties = new Map();
  const { markup, style, usesNothing, usesRetainedCondition, usesKeyedRepeat, usesRepeat } = convertTemplate(template, unsupported, readStyle, adjacentStyles, assetBinding, hostProperties);
  for (const [name, location] of hostProperties) {
    if (names.has(name) || methodNames.has(name)) continue;
    if (reservedMembers.has(name)) unsupported.add(`propiedad implícita incompatible con Lit: ${name}`, location);
    else propertyDefinitions.push(`    ${name}: { attribute: false }`);
  }
  if (usesRepeat) {
    for (const node of syntax(item.definition)) {
      if (!['MemberExpression', 'OptionalMemberExpression'].includes(node.type)) continue;
      const property = node.computed ? node.property.value : node.property.name;
      if (property === 'model') unsupported.add('event.model en un controlador de dom-repeat', node);
    }
  }
  const className = item.definition.id?.name ?? item.name.split('-').map((part) => part[0].toUpperCase() + part.slice(1)).join('');
  const generatedNames = ['LitElement', 'html', ...(style ? [stylesheet ? 'unsafeCSS' : 'css'] : []),
    ...(stylesheet && style ? ['componentStyles'] : []), ...(usesNothing ? ['nothing'] : []),
    ...(usesRetainedCondition ? ['Directive', 'directive', 'retainWhen', 'noChange'] : []), ...(usesKeyedRepeat ? ['repeat'] : []), ...assets.values()];
  if (generatedNames.includes(className)) unsupported.add(`el nombre de clase coincide con un símbolo generado: ${className}`, item.definition.id);
  if (diagnostics.issues.length) return { name: item.name, version: item.version };
  const body = [
    propertyDefinitions.length ? '  static properties = {\n' + propertyDefinitions.join(',\n') + '\n  };' : '',
    style ? (stylesheet ? '  static styles = unsafeCSS(componentStyles);' : '  static styles = css`' + escapeTemplate(style) + '`;') : '',
    defaults.length ? '  constructor() {\n    super();\n' + defaults.join('\n') + '\n  }' : '',
    ...methods,
    '  render() {\n    return html`' + markup + '`;\n  }',
  ].filter(Boolean);
  const styleImport = style && stylesheet ? `import componentStyles from ${JSON.stringify('./' + basename(stylesheet) + '?inline')};\n` : '';
  const assetImports = [...assets].map(([specifier, name]) => `import ${name} from ${JSON.stringify(specifier)};\n`).join('');
  const conditionImport = usesRetainedCondition ? "import { Directive, directive } from 'lit/directive.js';\n" : '';
  const repeatImport = usesKeyedRepeat ? "import { repeat } from 'lit/directives/repeat.js';\n" : '';
  const code = `import { LitElement, html${style ? (stylesheet ? ', unsafeCSS' : ', css') : ''}${usesNothing ? ', nothing' : ''}${usesRetainedCondition ? ', noChange' : ''} } from 'lit';\n${conditionImport}${repeatImport}${styleImport}${assetImports}\n${usesRetainedCondition ? retainedConditionSource : ''}export class ${className} extends LitElement {\n${body.join('\n\n')}\n}\n\ncustomElements.define(${JSON.stringify(item.name)}, ${className});\n`;
  return { name: item.name, version: item.version, code, style };
}

export async function migrateComponent(directory, input, { output, dryRun = false, style = 'inline' } = {}) {
  const root = resolve(directory);
  const extension = extname(input);
  if (!/^\.(?:html?|m?js)$/i.test(extension)) throw new Error('Selecciona un archivo HTML o JavaScript');
  const file = await safeFile(root, input);
  if (!['inline', 'css', 'scss'].includes(style)) throw new Error('--style debe ser inline, css o scss');
  const target = output ?? input.slice(0, -extension.length) + '.lit.js';
  if (!/\.m?js$/i.test(target)) throw new Error('La salida debe ser un archivo JavaScript');
  const absolute = projectPath(root, target);
  const parent = await realpath(dirname(absolute));
  if (!inside(await realpath(root), parent)) throw new Error('La salida atraviesa un enlace fuera del proyecto');
  const stylesheet = style === 'inline' ? undefined : target.replace(/\.m?js$/i, '.' + style);
  const source = await readFile(file, 'utf8');
  const diagnostics = migrationDiagnostics(await realpath(root), file, source);
  const sharedStyles = /\.html?$/i.test(extension) ? await loadStyleImports(await loadProject(root), file, source, diagnostics) : [];
  const result = convert(source, file, parent, stylesheet, sharedStyles, diagnostics);
  const summary = { input: slash(input), output: slash(target), element: result.name, polymerVersion: result.version };
  if (diagnostics.issues.length) {
    if (dryRun) return { ...summary, blocked: true, diagnostics: diagnostics.issues };
    const messages = diagnostics.issues.map(({ file, line, column, message }) => `${file}:${line}:${column} ${message}`);
    const error = new Error(`Migración manual necesaria: ${messages.join('; ')}`);
    error.diagnostics = diagnostics.issues;
    throw error;
  }
  const styleCode = stylesheet && result.style ? rebaseStyle(result.style, dirname(file), parent) + '\n' : undefined;
  if (!dryRun) {
    const outputs = styleCode ? [[basename(stylesheet), styleCode], [basename(absolute), result.code]] : [[basename(absolute), result.code]];
    const created = [];
    try {
      for (const [name, contents] of outputs) {
        const path = resolve(parent, name);
        const handle = await open(path, 'wx');
        created.push(path);
        try { await handle.writeFile(contents); } finally { await handle.close(); }
      }
    } catch (error) {
      await Promise.all(created.map((path) => unlink(path)));
      throw error;
    }
  }
  return { ...summary, ...(styleCode ? { stylesheet: slash(stylesheet) } : {}),
    ...(dryRun ? { blocked: false, diagnostics: [], code: result.code, ...(styleCode ? { styleCode } : {}) } : {}) };
}

async function loadStyleImports(project, file, source, diagnostics) {
  const external = [];
  const active = new Set();
  const visited = new Set();
  const styleTags = new Set(['html', 'head', 'body', 'dom-module', 'template', 'style']);
  async function visit(filename, nodes) {
    active.add(filename);
    for (const { node } of nodes) {
      if (!isImport(node)) continue;
      const href = attr(node, 'href') ?? '';
      if (polymerImport.test(href)) continue;
      const from = slash(relative(project.root, filename));
      let imported;
      try {
        const ref = href && resolveReference(project, from, href);
        if (ref) imported = await safeFile(project.root, ref.path);
      } catch (error) {
        diagnostics.add(`HTML Import inaccesible: ${href} (${error.code ?? error.message})`, node, filename);
        continue;
      }
      if (!imported || active.has(imported)) {
        diagnostics.add(imported ? `Ciclo de HTML Imports durante la migración: ${href}` : `Migración manual necesaria para HTML Import: ${href}`, node, filename);
        continue;
      }
      if (visited.has(imported)) continue;
      const html = await readFile(imported, 'utf8');
      const importedNodes = [...walk(parse(html, { sourceCodeLocationInfo: true }))];
      const hasStyles = importedNodes.some(({ node: child }) => child.tagName === 'dom-module' && attr(child, 'id'));
      if (!hasStyles || importedNodes.some(({ node: child }) =>
        (child.tagName && !styleTags.has(child.tagName) && !isImport(child)) ||
        (child.nodeName === '#text' && child.parentNode?.tagName !== 'style' && child.value.trim()))) {
        diagnostics.add(`Migración manual necesaria para HTML Import que no contiene solo módulos de estilo: ${href}`, node, filename);
        continue;
      }
      await visit(imported, importedNodes);
      external.push({ nodes: importedNodes, directory: dirname(imported), filename: imported });
    }
    active.delete(filename);
    visited.add(filename);
  }
  await visit(file, [...walk(parse(source, { sourceCodeLocationInfo: true }))]);
  return external;
}

function rebaseStyle(css, source, target) {
  if (source === target) return css;
  let output = '';
  let offset = 0;
  for (const { value, index, length, imported } of cssUrlMatches(css)) {
    if (imported || externalUrl(value) || value.startsWith('/')) continue;
    const [, path, suffix] = /^([^?#]+)(.*)$/.exec(value) ?? [];
    if (!path) continue;
    const rebased = slash(relative(target, resolve(source, decodeURIComponent(path)))).split('/').map(encodeURIComponent).join('/') + suffix;
    output += css.slice(offset, index) + 'url(' + JSON.stringify(rebased) + ')';
    offset = index + length;
  }
  return output + css.slice(offset);
}
