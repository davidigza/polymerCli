import { parentPort, workerData } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import { relative } from 'node:path';
import analyzerLib from 'polymer-analyzer';
import linterLib from 'polymer-linter';
import filterLib from 'polymer-analyzer/lib/warning/warning-filter.js';
import { safeFile, slash } from '../project.js';
const { Analyzer, FsUrlLoader, PackageUrlResolver, generateAnalysis, applyEdits, makeParseLoader, Severity } = analyzerLib;
const { root, componentDir, config, files, mode, rules, fix, edits = [] } = workerData;
class LocalLoader extends FsUrlLoader {
  async load(url) {
    const path = this.getFilePath(url);
    if (!path.successful) throw new Error(path.error);
    return readFile(await safeFile(root, path.value), 'utf8');
  }
}
try {
  const loader = new LocalLoader(root);
  const resolver = new PackageUrlResolver({ packageDir: root, componentDir });
  const analyzer = new Analyzer({ urlLoader: loader, urlResolver: resolver, ...(config.moduleResolution === 'node' ? { moduleResolution: 'node' } : {}) });
  let analysis, warnings;
  if (mode === 'lint') {
    const selected = linterLib.registry.getRules(rules ?? config.lint?.rules ?? ['polymer-1']);
    ({ analysis, warnings } = await new linterLib.Linter(selected, analyzer).lint(files));
  } else {
    analysis = await analyzer.analyze(files);
    warnings = analysis.getWarnings();
  }
  const filter = new filterLib.WarningFilter({ minimumSeverity: Severity.INFO, warningCodesToIgnore: new Set(config.lint?.ignoreWarnings ?? []), filesToIgnore: config.lint?.filesToIgnore ?? [] });
  warnings = warnings.filter((warning) => !filter.shouldIgnore(warning));
  const changed = [];
  let incompatibleEdits = 0;
  if (fix) {
    const fixes = warnings.flatMap((warning) => [...(warning.fix ? [warning.fix] : []), ...(warning.actions ?? []).filter((action) => action.kind === 'edit' && edits.includes(action.code)).map((action) => action.edit)]);
    const result = await applyEdits(fixes, makeParseLoader(analyzer, analysis));
    incompatibleEdits = result.incompatibleEdits.length;
    for (const [url, contents] of result.editedFiles) {
      const path = loader.getFilePath(url);
      if (!path.successful) throw new Error(path.error);
      const file = await safeFile(root, path.value);
      changed.push({ file: slash(relative(root,file)), original: await readFile(file,'utf8'), contents });
    }
  }
  const metadata = mode === 'analyze' ? generateAnalysis(analysis, resolver, (feature) => feature.sourceRange != null && !/(?:^|\/)(?:test|bower_components|node_modules)\//.test(resolver.relative(feature.sourceRange.file))) : undefined;
  parentPort.postMessage({ metadata, warnings: warnings.map((warning) => ({ code: warning.code, message: warning.message, severity: warning.severity, file: warning.sourceRange ? resolver.relative(warning.sourceRange.file) : null, range: warning.sourceRange, fixable: !!warning.fix })), changed, incompatibleEdits });
} catch (error) { parentPort.postMessage({ error: error.stack ?? error.message }); }
