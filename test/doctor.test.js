import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { inspectProject } from '../src/doctor.js';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'polymer-modern-'));
  t.onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('diagnostica un proyecto Polymer 3 y conserva su configuración', async (t) => {
  const root = await fixture(t);
  const config = { entrypoint: 'index.html', builds: [{ preset: 'es6-bundled' }] };
  await writeFile(join(root, 'polymer.json'), JSON.stringify(config));
  await writeFile(join(root, 'package.json'), '{}');
  const report = JSON.parse(execFileSync(process.execPath, ['src/cli.js', 'doctor', '--root', root, '--json'], { encoding: 'utf8' }));
  assert.equal(report.healthy, true);
  assert.deepEqual(report.config, config);
  assert.equal(report.migration.build, 'implemented');
});

test('detecta proyecto ausente y runtime anterior a 24', async (t) => {
  const report = await inspectProject(await fixture(t), '22.0.0');
  assert.equal(report.healthy, false);
  assert.equal(report.checks[0].ok, false);
});

test('informa de JSON inválido con salida de error', async (t) => {
  const root = await fixture(t);
  await writeFile(join(root, 'polymer.json'), '{broken');
  const result = spawnSync(process.execPath, ['src/cli.js', 'doctor', '--root', root], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /polymer.json/);
});

test('advierte sobre Bower sin asumir compatibilidad', async (t) => {
  const root = await fixture(t);
  await writeFile(join(root, 'bower.json'), '{}');
  assert.match((await inspectProject(root)).warnings[0], /Polymer 1/);
});
