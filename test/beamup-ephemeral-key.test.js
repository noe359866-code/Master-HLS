import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { keyPaths, registerKey, revokeKey } from '../scripts/beamup-ephemeral-key.js';
import { controlKeyFromCli, syncBeamupKeys } from '../scripts/beamup-sync-keys.js';

const OWNER = 'noe359866-code';
function runner(t, overrides = {}) {
  const temp = mkdtempSync(path.join(tmpdir(), 'beamup-ephemeral-test-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  return {
    RUNNER_TEMP: temp,
    GITHUB_REPOSITORY_OWNER: OWNER,
    GITHUB_RUN_ID: '12345',
    BEAMUP_GH_TOKEN: 'fixture-token-not-a-real-credential',
    ...overrides,
  };
}

function fakeKeygen(binary, args) {
  assert.equal(binary, 'ssh-keygen');
  assert.ok(args.includes('ed25519'));
  const file = args[args.indexOf('-f') + 1];
  writeFileSync(file, 'private fixture; never upload or log this');
  writeFileSync(`${file}.pub`, `ssh-ed25519 ${'A'.repeat(48)} beamup-ci`);
}

function fakeGithub(calls, { login = OWNER, postStatus = 201, deleteStatus = 204, keys = [] } = {}) {
  return async (url, options) => {
    const pathName = new URL(url).pathname;
    calls.push({ method: options.method, pathName, auth: options.headers.Authorization, body: options.body });
    if (options.method === 'GET' && pathName === '/user') return Response.json({ login });
    if (options.method === 'GET' && pathName === '/user/keys') return Response.json(keys);
    if (options.method === 'POST' && pathName === '/user/keys') {
      return Response.json({ id: 4711 }, { status: postStatus });
    }
    if (options.method === 'DELETE' && /^\/user\/keys\/(?:4711|333)$/.test(pathName)) {
      return new Response(null, { status: deleteStatus });
    }
    throw new Error(`Unexpected fixture request ${pathName}`);
  };
}

test('runner creates and revokes only its own temporary key without storing private material in Git or outputs', async (t) => {
  const env = runner(t);
  const calls = [];
  const fetchImpl = fakeGithub(calls);
  const record = await registerKey({ env, fetchImpl, keygen: fakeKeygen });
  const files = keyPaths(env);
  assert.deepEqual(record, { id: 4711, title: 'beamup-ci Master-HLS run 12345' });
  assert.equal(existsSync(files.privateKey), true);
  assert.equal(statSync(files.privateKey).mode & 0o777, 0o600);
  assert.equal(statSync(files.dir).mode & 0o777, 0o700);
  assert.equal(statSync(files.idFile).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(files.idFile, 'utf8')), record);
  assert.ok(!readFileSync(files.idFile, 'utf8').includes('fixture-token'));
  assert.ok(!readFileSync(files.idFile, 'utf8').includes('private fixture'));
  const registration = JSON.parse(calls[2].body);
  assert.equal(registration.title, record.title);
  assert.match(registration.key, /^ssh-ed25519 /);
  assert.ok(!calls[2].body.includes('private fixture'));
  assert.deepEqual(calls.map(({ method, pathName }) => [method, pathName]), [
    ['GET', '/user'], ['GET', '/user/keys'], ['POST', '/user/keys'],
  ]);

  assert.equal(await revokeKey({ env, fetchImpl }), true);
  assert.equal(existsSync(files.dir), false);
  assert.equal(calls[3].auth, `Bearer ${env.BEAMUP_GH_TOKEN}`);
  assert.equal(calls[3].method, 'DELETE');
  assert.equal(calls[3].pathName, '/user/keys/4711');
});

test('a missing token or one from a different account is rejected before a private key is created', async (t) => {
  const env = runner(t);
  const files = keyPaths(env);
  let generated = false;
  const keygen = () => { generated = true; };
  await assert.rejects(registerKey({ env: { ...env, BEAMUP_GH_TOKEN: '' }, keygen }), /BEAMUP_GH_TOKEN/);
  const calls = [];
  await assert.rejects(registerKey({ env, fetchImpl: fakeGithub(calls, { login: 'someone-else' }), keygen }),
    /debe pertenecer a la cuenta dueña/);
  assert.equal(generated, false);
  assert.deepEqual(calls.map(({ method }) => method), ['GET']);
  assert.equal(existsSync(files.dir), false);
});

test('a failed GitHub registration removes the unregistered private key', async (t) => {
  const env = runner(t);
  const calls = [];
  await assert.rejects(registerKey({ env, fetchImpl: fakeGithub(calls, { postStatus: 403 }), keygen: fakeKeygen }), /HTTP 403/);
  assert.equal(existsSync(keyPaths(env).dir), false);
  assert.deepEqual(calls.map(({ method }) => method), ['GET', 'GET', 'POST']);
});

test('the next run prunes only old keys created by this project, never fresh or other-project keys', async (t) => {
  const env = runner(t);
  const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
  const recent = new Date().toISOString();
  const keys = [
    { id: 333, title: 'beamup-ci Master-HLS run 12', created_at: old },
    { id: 334, title: 'beamup-ci Master-HLS run 13', created_at: recent },
    { id: 335, title: 'beamup-ci streamflix-web123 run 14', created_at: old },
    { id: 336, title: 'mi otra clave', created_at: old },
    { id: 337, title: 'beamup-ci Master-HLS run 15', created_at: 'unknown' },
  ];
  const calls = [];
  const fetchImpl = fakeGithub(calls, { keys });
  await registerKey({ env, fetchImpl, keygen: fakeKeygen });
  assert.deepEqual(calls.map(({ method, pathName }) => [method, pathName]), [
    ['GET', '/user'], ['GET', '/user/keys'], ['DELETE', '/user/keys/333'], ['POST', '/user/keys'],
  ]);
  await revokeKey({ env, fetchImpl });
});

test('a failed revocation still destroys the runner private key and reports the orphan', async (t) => {
  const env = runner(t);
  const files = keyPaths(env);
  const calls = [];
  await registerKey({ env, fetchImpl: fakeGithub(calls), keygen: fakeKeygen });
  t.mock.method(console, 'error', () => {});
  await assert.rejects(revokeKey({ env, fetchImpl: fakeGithub(calls, { deleteStatus: 503 }) }), /HTTP 503/);
  assert.equal(existsSync(files.dir), false);
});

const CONTROL_KEY = '-----BEGIN OPENSSH PRIVATE KEY-----\npublic control key fixture\n-----END OPENSSH PRIVATE KEY-----';
const CONTROL_SOURCE = `const key = utils.base64('${Buffer.from(CONTROL_KEY).toString('base64')}')`;

function mockSyncSetup(t) {
  const env = runner(t);
  const files = keyPaths(env);
  const cliRoot = path.join(env.RUNNER_TEMP, 'global-fixture');
  const cliDir = path.join(cliRoot, 'beamup-cli', 'lib');
  mkdirSync(files.dir, { recursive: true, mode: 0o700 });
  mkdirSync(cliDir, { recursive: true });
  writeFileSync(files.idFile, JSON.stringify({ id: 4711, title: 'beamup-ci Master-HLS run 12345' }));
  writeFileSync(files.privateKey, 'private fixture');
  writeFileSync(path.join(cliDir, 'ssh.js'), CONTROL_SOURCE);
  return { env, files, cliRoot };
}

test('sync uses the CLI control key outside Git and accepts only a successful OpenSSH exit', async (t) => {
  const { env, files, cliRoot } = mockSyncSetup(t);
  const requests = [];
  const scan = (bin, args) => {
    requests.push({ bin, args });
    return 'a.baby-beamup.club ssh-ed25519 AAAAB3NzaC1yc2EAAAADAQABAAABAQD=\n';
  };
  const ssh = (bin, args) => {
    requests.push({ bin, args });
    const key = args[args.indexOf('-i') + 1];
    assert.equal(statSync(key).mode & 0o777, 0o600);
    assert.equal(readFileSync(key, 'utf8'), `${CONTROL_KEY}\n`);
    assert.ok(args.includes(`UserKnownHostsFile=${path.join(files.dir, 'known_hosts')}`));
    assert.equal(readFileSync(path.join(files.dir, 'known_hosts'), 'utf8').split(' ')[0], 'a.baby-beamup.club');
    assert.equal(args.at(-2), 'sync-github-keys');
    assert.equal(args.at(-1), OWNER);
  };
  await syncBeamupKeys(OWNER, { env, globalRoot: () => cliRoot, scan, ssh });
  assert.deepEqual(requests.map(({ bin }) => bin), ['ssh-keyscan', 'ssh']);
  assert.deepEqual(requests[0].args, ['-T', '10', 'a.baby-beamup.club']);
  assert.equal(existsSync(files.privateKey), true);
  assert.deepEqual(readdirSync(files.dir).sort(), ['github-key-id.json', 'id_ed25519', 'known_hosts']);
});

test('a failed sync reports failure and erases the control key, even across retries', async (t) => {
  const { env, files, cliRoot } = mockSyncSetup(t);
  const opts = {
    env, globalRoot: () => cliRoot,
    scan: () => 'a.baby-beamup.club ssh-ed25519 AAAAB3NzaC1yc2EAAAADAQABAAABAQD=\n',
    ssh: () => { throw new Error('SSH exit 1'); },
  };
  await assert.rejects(syncBeamupKeys(OWNER, opts), /rechazó sync-github-keys/);
  await assert.rejects(syncBeamupKeys(OWNER, opts), /rechazó sync-github-keys/);
  assert.deepEqual(readdirSync(files.dir).sort(), ['github-key-id.json', 'id_ed25519', 'known_hosts']);
});

test('sync rejects unexpected CLI data, failed scans, or another account', async (t) => {
  const { env, files, cliRoot } = mockSyncSetup(t);
  assert.equal(controlKeyFromCli(CONTROL_SOURCE), `${CONTROL_KEY}\n`);
  assert.throws(() => controlKeyFromCli('no key'), /no contiene/);
  assert.throws(() => controlKeyFromCli(`utils.base64('${Buffer.from('not a key').toString('base64')}')`), /formato inesperado/);
  await assert.rejects(syncBeamupKeys('bad/owner', { env }), /inválido/);
  await assert.rejects(syncBeamupKeys('another-user', { env }), /inválido/);
  await assert.rejects(syncBeamupKeys(OWNER, {
    env, globalRoot: () => cliRoot, scan: () => '',
  }), /no devolvió una clave de host/);
  assert.equal(existsSync(path.join(files.dir, 'known_hosts')), false);
});

test('Beamup Action deploys main automatically or manually, uses a PAT only to register/revoke and never stores the private key as an output', () => {
  const workflow = readFileSync(new URL('../.github/workflows/deploy-beamup.yml', import.meta.url), 'utf8');
  assert.match(workflow, /on:\s*\n\s*workflow_dispatch:/);
  assert.match(workflow, /^\s+push:\s*\n\s+branches: \[main\]/m);
  assert.match(workflow, /paths-ignore:/);
  assert.match(workflow, /inputs\.project_name \|\| vars\.BEAMUP_PROJECT/);
  assert.match(workflow, /node scripts\/beamup-project\.js/);
  assert.match(workflow, /node-version-file: '\.nvmrc'/);
  assert.match(workflow, /node scripts\/check-beamup\.js --offline/);
  assert.match(workflow, /node scripts\/http-smoke\.js/);
  assert.match(workflow, /if: github\.ref == 'refs\/heads\/main'/);
  assert.equal([...workflow.matchAll(/secrets\.BEAMUP_GH_TOKEN/g)].length, 2);
  assert.doesNotMatch(workflow, /BEAMUP_SSH_PRIVATE_KEY|ssh_private_key:|private_key=/);
  assert.match(workflow, /gh api "repos\/\$GITHUB_REPOSITORY\/commits\/main" --jq \.sha/);
  assert.match(workflow, /Re-run jobs reutiliza el SHA anterior/);
  assert.match(workflow, /node scripts\/beamup-ephemeral-key\.js register/);
  assert.match(workflow, /id: verify[\s\S]*node scripts\/check-beamup\.js/);
  assert.match(workflow, /if: failure\(\) && steps\.deploy\.outcome == 'success' && steps\.verify\.outcome == 'failure'/);
  assert.match(workflow, /ssh -T -i[\s\S]*dokku@a\.baby-beamup\.club logs "\$BEAMUP_APP"[\s\S]*tail -n 80/);
  assert.match(workflow, /if: always\(\)[\s\S]*node scripts\/beamup-ephemeral-key\.js revoke/);
  assert.match(workflow, /if: success\(\)[\s\S]*GITHUB_STEP_SUMMARY/);
  assert.match(workflow, /bash scripts\/beamup-push\.sh/);
  assert.match(workflow, /Commit de GitHub: \$GITHUB_SHA/);
});

test('the private key path must be outside the checkout', () => {
  assert.throws(() => keyPaths({ RUNNER_TEMP: './relative' }), /ruta absoluta/);
  assert.throws(() => keyPaths({ RUNNER_TEMP: process.cwd() }), /dentro del repositorio/);
});
