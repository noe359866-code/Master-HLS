import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { keyPaths } from './beamup-ephemeral-key.js';

const HOST = 'a.baby-beamup.club';
const CONTROL_KEY_RE = /utils\.base64\('([a-zA-Z0-9+/=]+)'\)/;

/** Beamup only accepts sync-github-keys from the publicly distributed CLI
 * control key. Load it from the pinned beamup-cli package, not this repository.
 * The CLI's NodeSSH helper does not check the remote command's exit status;
 * invoking OpenSSH directly makes a failed sync fail the deployment.
 */
export function controlKeyFromCli(source) {
  const encoded = source.match(CONTROL_KEY_RE)?.[1];
  if (!encoded) throw new Error('beamup-cli no contiene la clave de sincronización esperada.');
  const decoded = Buffer.from(encoded, 'base64').toString('utf8').trimEnd();
  if (!decoded.startsWith('-----BEGIN OPENSSH PRIVATE KEY-----\n') ||
      !decoded.endsWith('\n-----END OPENSSH PRIVATE KEY-----')) {
    throw new Error('La clave de control de beamup-cli tiene un formato inesperado.');
  }
  // The CLI's embedded key has no trailing newline, which OpenSSH requires.
  return `${decoded}\n`;
}

export async function syncBeamupKeys(owner, {
  env = process.env,
  globalRoot = () => execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(),
  scan = execFileSync,
  ssh = execFileSync,
} = {}) {
  if (!/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(String(owner || '')) ||
      owner.toLowerCase() !== String(env.GITHUB_REPOSITORY_OWNER || '').toLowerCase()) {
    throw new Error('Dueño de GitHub inválido para sincronizar claves de Beamup.');
  }
  const files = keyPaths(env);
  if (!existsSync(files.idFile) || !existsSync(files.privateKey)) {
    throw new Error('Falta la clave temporal registrada para sincronizar con Beamup.');
  }
  const cliFile = path.join(globalRoot(), 'beamup-cli', 'lib', 'ssh.js');
  const controlKey = controlKeyFromCli(readFileSync(cliFile, 'utf8'));
  const knownHosts = path.join(files.dir, 'known_hosts');
  let scanOutput;
  try {
    scanOutput = scan('ssh-keyscan', ['-T', '10', HOST], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000,
    });
  } catch {
    throw new Error('No se pudo obtener la clave de host SSH de Beamup.');
  }
  if (!String(scanOutput).split('\n').some((line) =>
    /^a\.baby-beamup\.club (?:ssh-ed25519|ecdsa-sha2-nistp256|ssh-rsa) [A-Za-z0-9+/=]+$/.test(line.trim()))) {
    throw new Error('Beamup no devolvió una clave de host SSH reconocible.');
  }
  // A failed sync can be retried within the same job; refresh the host scan.
  writeFileSync(knownHosts, scanOutput, { mode: 0o600, flag: 'w' });

  const controlDir = mkdtempSync(path.join(files.dir, 'control-'));
  const controlPath = path.join(controlDir, 'key');
  try {
    writeFileSync(controlPath, controlKey, { mode: 0o600, flag: 'wx' });
    try {
      ssh('ssh', [
        '-T', '-i', controlPath,
        '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes',
        '-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${knownHosts}`,
        '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=2',
        `dokku@${HOST}`, 'sync-github-keys', owner,
      ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 45_000 });
    } catch {
      throw new Error('Beamup rechazó sync-github-keys o no respondió (comprueba el acceso SSH).');
    }
    console.log(`Claves públicas de ${owner} sincronizadas con Beamup.`);
  } finally {
    rmSync(controlDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await syncBeamupKeys(process.env.GITHUB_REPOSITORY_OWNER);
  } catch (error) {
    console.error(`::error::No se pudieron sincronizar las claves con Beamup: ${error.message}`);
    process.exitCode = 1;
  }
}
