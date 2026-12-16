import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkBeamupContract } from '../scripts/beamup-contract.js';
import { beamupHash, getDefaultBeamupProject, normalizeBeamupOrigin, resolveBeamupProject, validateBeamupProject } from '../scripts/beamup-project.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const expectedOrigin = 'https://7e2a912be9c9-fanpelis-stremio.baby-beamup.club';

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'fanpelis-beamup-contract-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, 'src'));
  for (const file of ['.nvmrc', 'package.json', 'package-lock.json', 'Procfile', 'CHECKS', 'app.json', 'beamup.json', 'src/server.js', 'src/config.js']) {
    copyFileSync(path.join(root, file), path.join(dir, file));
  }
  return dir;
}

test('the repository follows the Beamup Node buildpack contract', async () => {
  const result = await checkBeamupContract({ lint: false });
  assert.equal(result.project, 'fanpelis-stremio');
  assert.equal(result.manifestId, 'com.fanpelis.stremio');
  assert.equal(result.version, JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version);
  assert.match(readFileSync(path.join(root, 'CHECKS'), 'utf8'), /^WAIT=2\nTIMEOUT=10\nATTEMPTS=6\n\/health "ok":true$/m);
  assert.equal(getDefaultBeamupProject(), 'fanpelis-stremio');
});

test('the offline contract rejects a root Dockerfile and a Docker project name', async (t) => {
  const dir = fixture(t);
  writeFileSync(path.join(dir, 'Dockerfile'), 'FROM node:22\n');
  await assert.rejects(checkBeamupContract({ root: dir, lint: false }), /Dockerfile en la raíz/);
  rmSync(path.join(dir, 'Dockerfile'));
  writeFileSync(path.join(dir, 'beamup.json'), JSON.stringify({ projectName: 'fanpelis-stremio-docker' }));
  await assert.rejects(checkBeamupContract({ root: dir, lint: false }), /NO contener docker/);
});

test('the offline contract rejects an npm-wrapped Procfile and missing Dokku health check', async (t) => {
  const dir = fixture(t);
  writeFileSync(path.join(dir, 'Procfile'), 'web: npm start\n');
  writeFileSync(path.join(dir, 'CHECKS'), 'WAIT=2\nTIMEOUT=10\nATTEMPTS=6\n/health "ok":false\n');
  await assert.rejects(checkBeamupContract({ root: dir, lint: false }), /Procfile debe contener web: node src\/server\.js/);
  await assert.rejects(checkBeamupContract({ root: dir, lint: false }), /CHECKS debe comprobar \/health/);
});

test('Beamup project selection matches Magnetar’s namespace and rejects Docker or foreign origins', () => {
  assert.equal(beamupHash('noe359866-code'), '7e2a912be9c9');
  assert.equal(beamupHash('NOE359866-CODE'), '7e2a912be9c9');
  assert.deepEqual(resolveBeamupProject({ owner: 'noe359866-code' }), {
    project: 'fanpelis-stremio', username_hashed: '7e2a912be9c9', origin: expectedOrigin,
  });
  assert.equal(resolveBeamupProject({ owner: 'noe359866-code', project: 'fanpelis-stremio', url: `${expectedOrigin}/` }).origin, expectedOrigin);
  assert.equal(resolveBeamupProject({ owner: 'noe359866-code', project: ' ', url: ' ' }).origin, expectedOrigin);
  assert.equal(validateBeamupProject('fanpelis-stremio'), 'fanpelis-stremio');
  for (const project of ['fanpelis-stremio-docker', 'docker-fanpelis', 'Fanpelis', 'fanpelis_stremio', 'a', '-fanpelis', 'fanpelis-', 'a'.repeat(51)]) {
    assert.throws(() => validateBeamupProject(project), /NO contener docker/);
  }
  for (const url of ['https://example.com', 'https://7e2a912be9c9-other.baby-beamup.club', `${expectedOrigin}/manifest.json`, `${expectedOrigin}?key=secret`]) {
    assert.throws(() => resolveBeamupProject({ owner: 'noe359866-code', url }), /origen HTTPS|debe ser el origen/);
  }
  assert.equal(normalizeBeamupOrigin('https://7e2a912be9c9-fanpelis-stremio-docker.baby-beamup.club'), 'https://7e2a912be9c9-fanpelis-stremio-docker.baby-beamup.club');
});

test('the project CLI writes only validated values to GitHub Actions outputs', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'fanpelis-beamup-output-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = path.join(dir, 'output');
  const result = spawnSync(process.execPath, ['scripts/beamup-project.js'], {
    cwd: root, env: { ...process.env, GITHUB_REPOSITORY_OWNER: 'noe359866-code', REQUESTED_PROJECT: '', REQUESTED_URL: '', GITHUB_OUTPUT: output }, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(output, 'utf8'), `project=fanpelis-stremio\nusername_hashed=7e2a912be9c9\norigin=${expectedOrigin}\n`);
  assert.match(result.stdout, /no verificado todavía/);
});
