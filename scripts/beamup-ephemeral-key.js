import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const API = 'https://api.github.com';
const TITLE_PREFIX = 'beamup-ci Master-HLS run ';
const ORPHAN_AGE_MS = 24 * 60 * 60 * 1000;

/** Keep the private key and the GitHub key ID outside the checkout. */
export function keyPaths(env = process.env) {
  const temp = env.RUNNER_TEMP;
  if (!temp || !path.isAbsolute(temp)) throw new Error('RUNNER_TEMP debe ser una ruta absoluta del runner.');
  const dir = path.join(temp, 'beamup-ephemeral');
  const checkout = path.resolve(process.cwd());
  if (dir === checkout || dir.startsWith(`${checkout}${path.sep}`)) {
    throw new Error('La clave SSH no debe crearse dentro del repositorio.');
  }
  return {
    dir,
    privateKey: path.join(dir, 'id_ed25519'),
    publicKey: path.join(dir, 'id_ed25519.pub'),
    idFile: path.join(dir, 'github-key-id.json'),
  };
}

function tokenFrom(env) {
  const token = String(env.BEAMUP_GH_TOKEN || '').trim();
  if (!token) throw new Error('Falta el secreto BEAMUP_GH_TOKEN en Actions. No pegues el token en código ni en el chat.');
  return token;
}

function ownerFrom(env) {
  const owner = String(env.GITHUB_REPOSITORY_OWNER || '').trim();
  if (!/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(owner)) throw new Error('Dueño del repositorio inválido.');
  return owner;
}

async function github(method, route, token, { fetchImpl = fetch, body } = {}) {
  const response = await fetchImpl(`${API}${route}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    // Do not print API response bodies: they can contain account or token data.
    const error = new Error(`GitHub ${method} ${route}: HTTP ${response.status}. Revisa el permiso Git SSH keys (Read and write).`);
    error.status = response.status;
    throw error;
  }
  return response.status === 204 ? null : response.json();
}

/** Clean up only abandoned keys from this repo, never another Beamup project.
 * The job has a 30-minute timeout, so a key older than 24 hours cannot belong
 * to a still-running deployment. Manual removal is still needed after a cancel.
 */
async function pruneOrphanedKeys(token, fetchImpl) {
  let keys;
  try {
    keys = await github('GET', '/user/keys?per_page=100', token, { fetchImpl });
  } catch {
    console.warn('::warning::No se pudieron revisar claves SSH huérfanas; compruébalas manualmente en GitHub.');
    return;
  }
  if (!Array.isArray(keys)) return;
  for (const key of keys) {
    if (!Number.isSafeInteger(key?.id) || key.id <= 0 ||
        !new RegExp(`^${TITLE_PREFIX}\\d+$`).test(String(key.title || ''))) continue;
    const createdAt = Date.parse(key.created_at || '');
    if (!Number.isFinite(createdAt) || createdAt > Date.now() - ORPHAN_AGE_MS) continue;
    try {
      await github('DELETE', `/user/keys/${key.id}`, token, { fetchImpl });
      console.log(`Clave SSH huérfana ${key.title} revocada.`);
    } catch {
      console.warn(`::warning::Elimina manualmente la clave SSH huérfana ${key.title} (${key.id}) en GitHub.`);
    }
  }
}

/** Generate an ephemeral key, register its public half on the repository owner's account. */
export async function registerKey({ env = process.env, fetchImpl = fetch, keygen = execFileSync } = {}) {
  const token = tokenFrom(env);
  const owner = ownerFrom(env);
  const files = keyPaths(env);
  const user = await github('GET', '/user', token, { fetchImpl });
  if (String(user?.login || '').toLowerCase() !== owner.toLowerCase()) {
    throw new Error('BEAMUP_GH_TOKEN debe pertenecer a la cuenta dueña de este repositorio.');
  }
  if (existsSync(files.idFile) || existsSync(files.privateKey)) {
    throw new Error('Ya hay una clave Beamup pendiente en este runner; no se reemplazará.');
  }
  await pruneOrphanedKeys(token, fetchImpl);

  mkdirSync(files.dir, { recursive: true, mode: 0o700 });
  chmodSync(files.dir, 0o700);
  const runId = /^\d+$/.test(String(env.GITHUB_RUN_ID || '')) ? env.GITHUB_RUN_ID : 'local';
  const title = `${TITLE_PREFIX}${runId}`;
  let createdId;
  try {
    keygen('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `beamup-ci-${runId}`, '-f', files.privateKey],
      { stdio: ['ignore', 'ignore', 'pipe'] });
    chmodSync(files.privateKey, 0o600);
    const publicKey = readFileSync(files.publicKey, 'utf8').trim();
    if (!/^ssh-ed25519 [a-zA-Z0-9+/=]{30,}(?:\s+[^\r\n]+)?$/.test(publicKey)) {
      throw new Error('ssh-keygen no generó una clave pública Ed25519 válida.');
    }
    const created = await github('POST', '/user/keys', token, { fetchImpl, body: { title, key: publicKey } });
    createdId = created?.id;
    if (!Number.isSafeInteger(createdId) || createdId <= 0) {
      throw new Error('GitHub no devolvió el ID de la clave creada; revísala en Settings → SSH and GPG keys.');
    }
    // Save immediately after POST, before any other operation, so an error in
    // later steps still leaves enough information for the always() cleanup.
    writeFileSync(files.idFile, JSON.stringify({ id: createdId, title }), { mode: 0o600, flag: 'wx' });
    console.log(`Clave temporal ${title} registrada; se revocará al finalizar el workflow.`);
    return { id: createdId, title };
  } catch (error) {
    if (createdId && !existsSync(files.idFile)) {
      try { await github('DELETE', `/user/keys/${createdId}`, token, { fetchImpl }); }
      catch { console.error(`::warning::Elimina manualmente la clave ${title} (${createdId}) de tu cuenta GitHub.`); }
    }
    // No private key is needed after a failed registration. If the ID was
    // saved, leave it only for the always() revocation step.
    if (!existsSync(files.idFile)) rmSync(files.dir, { recursive: true, force: true });
    throw error;
  }
}

/** Revoke only the key created by THIS run; never prune another project's keys. */
export async function revokeKey({ env = process.env, fetchImpl = fetch } = {}) {
  const files = keyPaths(env);
  try {
    if (!existsSync(files.idFile)) {
      console.log('No se registró una clave SSH en este job.');
      return false;
    }
    const record = JSON.parse(readFileSync(files.idFile, 'utf8'));
    if (!Number.isSafeInteger(record.id) || record.id <= 0 ||
        !String(record.title || '').startsWith(TITLE_PREFIX)) {
      throw new Error('El identificador de la clave temporal no es válido; revísala manualmente en GitHub.');
    }
    try {
      await github('DELETE', `/user/keys/${record.id}`, tokenFrom(env), { fetchImpl });
    } catch (error) {
      if (error.status !== 404) {
        console.error(`::error::No se pudo revocar ${record.title} (${record.id}). Elimínala manualmente en Settings → SSH and GPG keys.`);
        throw error;
      }
    }
    console.log(`Clave temporal ${record.title} revocada.`);
    return true;
  } finally {
    // Even if GitHub is unavailable, the runner must not retain the private
    // key. A leftover public key is inert after the hosted runner is destroyed.
    rmSync(files.dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv[2] === 'register') await registerKey();
    else if (process.argv[2] === 'revoke') await revokeKey();
    else throw new Error('Uso: node scripts/beamup-ephemeral-key.js register|revoke');
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
