import { loadProject, projectSources } from '../project.js';
import { analyzeProject, graphReport } from '../graph.js';
export async function analyze(directory, { lint = false, input } = {}) {
  const project = await loadProject(directory);
  const graph = await analyzeProject(project, await projectSources(project, input ?? project.config.sources, !input));
  if (lint) {
    const names = new Map();
    for (const element of graph.elements) {
      if (typeof element.name !== 'string' || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(element.name)) graph.errors.push({ file: element.file, message: 'Polymer({is}) requiere un nombre de custom element válido' });
      else if (names.has(element.name)) graph.errors.push({ file: element.file, message: `Registro duplicado de ${element.name}; primero en ${names.get(element.name)}` });
      else names.set(element.name, element.file);
    }
  }
  return graphReport(project, graph);
}
