import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getBaseConfig } from '../src/config.js';
import { buildManifest } from '../src/server.js';
import { getDefaultBeamupProject } from './beamup-project.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

/** Reproduce Beamup's Node buildpack and Stremio manifest requirements without network access. */
export async function checkBeamupContract({ root = ROOT, lint = true } = {}) {
  const errors = [];
  const check = (condition, message) => { if (!condition) errors.push(message); };
  const text = (file) => {
    try { return readFileSync(path.join(root, file), 'utf8'); }
    catch { errors.push(`Falta o no se puede leer ${file}.`); return ''; }
  };
  const json = (file) => {
    const raw = text(file);
    if (!raw) return {};
    try { return JSON.parse(raw); }
    catch { errors.push(`${file} no contiene JSON válido.`); return {}; }
  };

  check(!existsSync(path.join(root, 'Dockerfile')), 'Dockerfile en la raíz: Dokku elegiría Docker en lugar del buildpack de Node.');
  const pkg = json('package.json');
  const lock = json('package-lock.json');
  check(pkg.scripts?.start === 'node src/server.js', 'package.json debe arrancar con node src/server.js.');
  check(Boolean(pkg.engines?.node), 'package.json debe declarar engines.node.');
  check(pkg.version && lock.version === pkg.version && lock.packages?.['']?.version === pkg.version,
    'La versión de package.json y package-lock.json debe coincidir.');
  check(pkg.engines?.node && lock.packages?.['']?.engines?.node === pkg.engines.node,
    'engines.node debe coincidir en package.json y package-lock.json.');
  check(pkg.devDependencies?.['stremio-addon-linter'] &&
    lock.packages?.['']?.devDependencies?.['stremio-addon-linter'] === pkg.devDependencies['stremio-addon-linter'],
  'stremio-addon-linter debe estar sincronizado como dependencia de desarrollo.');
  check(/^22(?:\.\d+){0,2}$/.test(text('.nvmrc').trim()), '.nvmrc debe seleccionar Node 22.');
  check(text('Procfile').trim() === 'web: node src/server.js', 'Procfile debe contener web: node src/server.js.');

  const checks = text('CHECKS').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
  for (const key of ['WAIT', 'TIMEOUT', 'ATTEMPTS']) {
    check(checks.some((line) => new RegExp(`^${key}=[1-9]\\d*$`).test(line)), `CHECKS debe fijar ${key} a un número positivo.`);
  }
  check(checks.includes('/health "ok":true'), 'CHECKS debe comprobar /health y el JSON "ok":true.');

  const app = json('app.json');
  check(app.stack === 'heroku-22', 'app.json debe declarar stack heroku-22.');
  check(app.buildpacks?.some((buildpack) => buildpack?.url === 'heroku/nodejs'), 'app.json debe declarar el buildpack heroku/nodejs.');
  check(app.healthchecks?.web?.some((probe) => probe?.type === 'startup' && probe.path === '/health'),
    'app.json debe declarar un healthcheck de arranque para /health.');

  let project;
  try { project = getDefaultBeamupProject({ root }); }
  catch (error) { errors.push(error.message); }
  if (project) check(app.name === project, 'app.json y beamup.json deben usar el mismo proyecto.');

  const server = text('src/server.js');
  const config = text('src/config.js');
  check(/env\.PORT/.test(config) && /app\.listen\(baseConfig\.port, '0\.0\.0\.0'/.test(server),
    'El servidor debe leer PORT y escuchar en 0.0.0.0.');
  check(/server\.keepAliveTimeout\s*=\s*65_000/.test(server) && /server\.headersTimeout\s*=\s*66_000/.test(server),
    'El servidor debe fijar keepAliveTimeout=65s y headersTimeout=66s para Nginx.');
  check(/process\.on\('SIGTERM'/.test(server) && /server\.close\(/.test(server), 'El servidor debe cerrar elegantemente al recibir SIGTERM.');
  check(getBaseConfig({ PORT: '8123' }).port === 8123, 'La configuración debe respetar el PORT asignado por Beamup.');

  if (lint) {
    const origin = `https://000000000000-${project || 'fanpelis-stremio'}.baby-beamup.club`;
    const manifest = buildManifest(getBaseConfig({}), origin);
    check(manifest.resources?.length === 1 && manifest.resources[0] === 'stream' && Array.isArray(manifest.catalogs) && manifest.catalogs.length === 0,
      'El manifiesto debe anunciar exclusivamente stream y ningún catálogo.');
    check(manifest.version === pkg.version, 'El manifiesto y package.json deben usar la misma versión.');
    try {
      const { lintManifest } = await import('stremio-addon-linter');
      const result = lintManifest(manifest);
      if (!result.valid) {
        const details = (result.errors || []).map((entry) => entry.message || String(entry)).join('; ');
        errors.push(`stremio-addon-linter rechaza el manifiesto: ${details || 'sin detalle'}`);
      }
    } catch {
      errors.push('No se pudo ejecutar stremio-addon-linter; instala las dependencias de desarrollo con npm ci.');
    }
  }

  if (errors.length) throw new Error(errors.join('\n'));
  return { project, version: pkg.version, manifestId: 'com.fanpelis.stremio' };
}
