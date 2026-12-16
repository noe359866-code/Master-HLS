import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/beamup-push.sh', import.meta.url));
const fakeGit = `#!/usr/bin/env bash
set -eu
printf '%s\\n' "$*" >> "$FAKE_GIT_LOG"
if [[ "$1" == 'push' ]]; then
  count=0
  if [[ -f "$FAKE_GIT_COUNT" ]]; then count=$(cat "$FAKE_GIT_COUNT"); fi
  count=$((count + 1))
  printf '%s' "$count" > "$FAKE_GIT_COUNT"
  if [[ "$FAKE_MODE" == 'fail' ]]; then echo 'remote failure' >&2; exit 17; fi
  if [[ "$FAKE_MODE" == 'always-up-to-date' || ( "$FAKE_MODE" == 'porcelain-up-to-date' && "$count" == 1 ) ]]; then
    printf '=\\tHEAD:refs/heads/master\\t[up to date]\\n'
  elif [[ "$FAKE_MODE" == 'plain-up-to-date' && "$count" == 1 ]]; then
    echo 'Everything up-to-date' >&2
  else
    printf '+\\tHEAD:refs/heads/master\\told...new (forced update)\\n'
  fi
elif [[ "$*" == *'commit --allow-empty'* ]]; then
  echo 'empty commit created'
else
  echo "unexpected git invocation: $*" >&2
  exit 19
fi
`;

function setup(t, mode) {
  const dir = mkdtempSync(path.join(tmpdir(), 'beamup-push-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  const git = path.join(bin, 'git');
  writeFileSync(git, fakeGit, { mode: 0o755 });
  chmodSync(git, 0o755);
  const log = path.join(dir, 'git.log');
  const count = path.join(dir, 'count');
  const env = {
    ...process.env,
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    RUNNER_TEMP: dir,
    FAKE_GIT_LOG: log,
    FAKE_GIT_COUNT: count,
    FAKE_MODE: mode,
    GITHUB_SHA: '0123456789abcdef',
    GITHUB_RUN_ID: '12345',
    GITHUB_RUN_ATTEMPT: '2',
  };
  const run = () => spawnSync('bash', [script], { env, encoding: 'utf8' });
  const calls = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  return { run, calls };
}

test('Beamup pushes the tested commit once when master changes', (t) => {
  const { run, calls } = setup(t, 'updated');
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls(), ['push --porcelain --force beamup HEAD:master']);
  assert.doesNotMatch(result.stdout, /commit vacío/);
});

test('Beamup creates a runner-only empty commit when porcelain reports up to date', (t) => {
  const { run, calls } = setup(t, 'porcelain-up-to-date');
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const commands = calls();
  assert.equal(commands.length, 3);
  assert.equal(commands[0], 'push --porcelain --force beamup HEAD:master');
  assert.match(commands[1], /commit --allow-empty/);
  assert.match(commands[1], /Beamup redeploy: run 12345 attempt 2/);
  assert.match(commands[1], /Source commit: 0123456789abcdef/);
  assert.equal(commands[2], commands[0]);
  assert.ok(commands.every((command) => !command.includes('push origin')));
  assert.match(result.stdout, /commit vacío solo en el runner/);
});

test('Beamup also recognizes Git’s plain up-to-date message', (t) => {
  const { run, calls } = setup(t, 'plain-up-to-date');
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(calls().filter((command) => command.startsWith('push ')).length, 2);
  assert.equal(calls().filter((command) => command.includes('commit --allow-empty')).length, 1);
});

test('Beamup preserves a failed push and does not create an empty commit', (t) => {
  const { run, calls } = setup(t, 'fail');
  const result = run();
  assert.equal(result.status, 17);
  assert.deepEqual(calls(), ['push --porcelain --force beamup HEAD:master']);
  assert.match(result.stdout, /remote failure/);
});

test('Beamup fails if a second push still reports the same ref', (t) => {
  const { run, calls } = setup(t, 'always-up-to-date');
  const result = run();
  assert.equal(result.status, 1);
  assert.equal(calls().filter((command) => command.startsWith('push ')).length, 2);
  assert.match(result.stdout, /no se pudo forzar el redespliegue/);
});

test('a real Git remote runs its hook again after an up-to-date push without changing the tested tree', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'beamup-real-push-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const remote = path.join(dir, 'remote.git');
  const work = path.join(dir, 'work');
  const hookLog = path.join(dir, 'hooks.log');
  const env = { ...process.env, HOOK_LOG: hookLog, RUNNER_TEMP: dir, GITHUB_SHA: '0123456789abcdef', GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2' };
  const git = (args, cwd = work) => {
    const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git(['init', '--bare', '-q', remote], dir);
  git(['init', '-q', '-b', 'master', work], dir);
  git(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'tested source']);
  const original = git(['rev-parse', 'HEAD']);
  git(['remote', 'add', 'beamup', remote]);
  const hook = path.join(remote, 'hooks', 'post-receive');
  writeFileSync(hook, '#!/bin/sh\nprintf "deploy\\n" >> "$HOOK_LOG"\n', { mode: 0o755 });
  chmodSync(hook, 0o755);
  git(['push', '--quiet', 'beamup', 'HEAD:master']);
  assert.equal(readFileSync(hookLog, 'utf8').trim().split('\n').length, 1);

  const result = spawnSync('bash', [script], { cwd: work, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /commit vacío solo en el runner/);
  assert.equal(readFileSync(hookLog, 'utf8').trim().split('\n').length, 2);
  assert.notEqual(git(['rev-parse', 'HEAD']), original);
  assert.equal(git(['diff', '--quiet', original, 'HEAD']), '');
  assert.equal(git(['--git-dir', remote, 'rev-parse', 'refs/heads/master'], dir), git(['rev-parse', 'HEAD']));
  assert.equal(git(['remote']), 'beamup');
});
