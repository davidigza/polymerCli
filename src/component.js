import { parse as parseJs } from '@babel/parser';
import { attr, isScript, parse, walk } from './html.js';

export const memberName = (node) => node?.computed ? undefined : node?.key?.name ?? node?.key?.value;
export const member = (node, name) => node?.properties?.find((property) => memberName(property) === name);
export const returned = (method) => method?.body?.body?.length === 1 && method.body.body[0].type === 'ReturnStatement'
  ? method.body.body[0].argument : undefined;

export function* syntax(node) {
  if (!node || typeof node.type !== 'string') return;
  yield node;
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) for (const item of child) yield* syntax(item);
    else yield* syntax(child);
  }
}

export function* componentDefinitions(program) {
  const statements = [...syntax(program)];
  for (const node of statements) {
    if (node.type !== 'CallExpression') continue;
    if (node.callee.type === 'Identifier' && node.callee.name === 'Polymer' && node.arguments[0]?.type === 'ObjectExpression') {
      const definition = node.arguments[0];
      const name = member(definition, 'is')?.value?.value;
      if (typeof name === 'string') yield { name, definition, methods: definition.properties, version: 1 };
    }
    if (node.callee.type === 'MemberExpression' && !node.callee.computed && node.callee.object.name === 'customElements' && node.callee.property.name === 'define') {
      const [tag, reference] = node.arguments;
      const definition = reference?.type === 'Identifier'
        ? statements.find((candidate) => candidate.type === 'ClassDeclaration' && candidate.id?.name === reference.name)
        : reference?.type === 'ClassExpression' ? reference : undefined;
      if (!definition) continue;
      const methods = definition.body.body;
      const name = tag?.type === 'StringLiteral' ? tag.value : returned(methods.find((item) => item.static && memberName(item) === 'is'))?.value;
      if (typeof name === 'string') yield { name, definition, methods, version: 2 };
    }
  }
}

export function inspectComponents(source, html) {
  const document = html ? parse(source, { sourceCodeLocationInfo: true }) : undefined;
  const nodes = document ? [...walk(document)] : [];
  const scripts = html ? nodes.filter(({ node, inert }) => !inert && isScript(node) && !attr(node, 'src')).map(({ node }) => {
    const location = node.sourceCodeLocation;
    const offset = location.startTag.endOffset;
    return { code: source.slice(offset, location.endTag?.startOffset ?? location.endOffset), offset };
  }) : [{ code: source, offset: 0 }];
  const modules = new Map(nodes.filter(({ node }) => node.tagName === 'dom-module').map(({ node }) => [attr(node, 'id'), node]));
  const components = [];
  const behaviors = [];
  const errors = [];
  for (const script of scripts) {
    let program;
    try { program = parseJs(script.code, { sourceType: 'unambiguous' }).program; }
    catch (error) { errors.push({ message: error.message, offset: script.offset + (error.pos ?? 0) }); continue; }
    script.program = program;
    for (const declaration of program.body) {
      if (declaration.type !== 'VariableDeclaration' || !declaration.leadingComments?.some((comment) => /@polymerBehavior\b/.test(comment.value))) continue;
      for (const variable of declaration.declarations) {
        if (variable.id.type === 'Identifier' && variable.init?.type === 'ObjectExpression') behaviors.push({ name: variable.id.name, definition: variable.init, ...script });
      }
    }
    for (const component of componentDefinitions(program)) {
      const template = modules.get(component.name)?.childNodes.find((node) => node.tagName === 'template');
      components.push({ ...component, template, program, ...script });
    }
  }
  return { document, nodes, components, behaviors, errors, scripts };
}

export function declaredProperties(component) {
  const object = component.version === 1
    ? member(component.definition, 'properties')?.value
    : returned(component.methods.find((method) => method.static && memberName(method) === 'properties'));
  return object?.type === 'ObjectExpression' ? object.properties : [];
}
