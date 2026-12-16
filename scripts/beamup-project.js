import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

/** The Beamup swarm treats any name containing "docker" as a Dockerfile app. */
export function validateBeamupProject(raw) {
  const project = String(raw || '').trim();
  if (!/^[a-z][a-z0-9-]{1,48}[a-z0-9]$/.test(project) || project.includes('docker')) {
    throw new Error('El proyecto Beamup debe tener 3–50 caracteres en minúsculas, empezar por letra, terminar en letra o número y NO contener docker (este repositorio usa el buildpack de Node).');
  }
  return project;
}

export function getDefaultBeamupProject({ root = ROOT } = {}) {
  let data;
  try { data = JSON.parse(readFileSync(path.join(root, 'beamup.json'), 'utf8')); }
  catch { throw new Error('No se pudo leer beamup.json con el proyecto de Beamup.'); }
  return validateBeamupProject(data?.projectName);
}

/** Accept only official public Beamup origins, never arbitrary fetch targets. */
export function normalizeBeamupOrigin(raw) {
  try {
    const url = new URL(String(raw || ''));
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash ||
        !/^[a-f0-9]{12}-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.baby-beamup\.club$/.test(url.hostname)) {
      throw new Error('Invalid Beamup origin');
    }
    return url.origin;
  } catch {
    throw new Error('Se requiere el origen HTTPS de Beamup, sin ruta, query ni credenciales.');
  }
}

/** Beamup's CLI hashes the lowercased GitHub account plus a literal newline. */
export function beamupHash(owner) {
  const account = String(owner || '').trim().toLowerCase();
  if (!/^[a-z\d](?:[a-z\d-]{0,38})$/.test(account)) throw new Error('Dueño de GitHub inválido para Beamup.');
  return createHash('sha256').update(`${account}\n`).digest('hex').slice(0, 12);
}

export function resolveBeamupProject({ owner, project, url, root = ROOT } = {}) {
  const selected = validateBeamupProject(String(project || '').trim() || getDefaultBeamupProject({ root }));
  const hash = beamupHash(owner);
  const origin = `https://${hash}-${selected}.baby-beamup.club`;
  const requestedUrl = String(url || '').trim();
  if (requestedUrl && normalizeBeamupOrigin(requestedUrl) !== origin) {
    throw new Error(`La URL debe ser el origen HTTPS oficial del proyecto ${selected} y de la cuenta dueña: ${origin}`);
  }
  return { project: selected, username_hashed: hash, origin };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = resolveBeamupProject({
      owner: process.env.GITHUB_REPOSITORY_OWNER,
      project: process.env.REQUESTED_PROJECT,
      url: process.env.REQUESTED_URL,
    });
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(result).map(([key, value]) => `${key}=${value}\n`).join(''));
    }
    console.log(`Proyecto Beamup: ${result.project}`);
    console.log(`Origen esperado (no verificado todavía): ${result.origin}`);
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
