import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { validate, metadata } from './release.mjs';

const ci = dirname(fileURLToPath(import.meta.url));
function fixture(t) {
  const root = mkdtempSync(resolve(tmpdir(), 'multica-ci-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(resolve(root, 'ci'));
  writeFileSync(resolve(root, 'ci/production.yaml'), 'backend:\n  replicas: 2\nfrontend:\n  replicas: 2\n');
  return { root, env: {
    TARGET_NAMESPACE: 'multica-prod', RELEASE_NAME: 'multica', FRONTEND_DOMAIN: 'tasks.example.com',
    BACKEND_DOMAIN: 'api.example.com', EXISTING_SECRET: 'application-secret', IMAGE_PULL_SECRET: 'registry-secret',
    VALUES_FILE: 'ci/production.yaml', SOURCE_COMMIT: 'a'.repeat(40), BUILD_NUMBER: '17', IMAGE_TAG: `${'a'.repeat(12)}-17`,
    BUILD_DATE: '2026-12-30T00:00:00Z', IMAGE_REGISTRY: 'registry.example.com/nova-inf', DEPLOY_PRODUCTION: 'false',
  } };
}

test('mandatory inputs reject unknown targets, unsafe shell values and floating tags', t => {
  const { root, env } = fixture(t);
  validate(env, root);
  for (const key of ['TARGET_NAMESPACE', 'RELEASE_NAME', 'FRONTEND_DOMAIN', 'BACKEND_DOMAIN', 'EXISTING_SECRET', 'IMAGE_PULL_SECRET', 'VALUES_FILE']) {
    assert.throws(() => validate({ ...env, [key]: '' }, root), undefined, key);
  }
  for (const [key, value] of [['TARGET_NAMESPACE', 'ops'], ['TARGET_NAMESPACE', 'default'], ['RELEASE_NAME', 'x;echo bad'],
    ['FRONTEND_DOMAIN', 'a.com,backend.replicas=0'], ['IMAGE_TAG', 'latest'], ['VALUES_FILE', '../outside.yaml']]) {
    assert.throws(() => validate({ ...env, [key]: value }, root), undefined, `${key}=${value}`);
  }
  assert.throws(() => validate({ ...env, DEPLOY_PRODUCTION: 'true' }, root), /APPROVERS/);
  validate({ ...env, DEPLOY_PRODUCTION: 'true', PRODUCTION_APPROVERS: 'release-ops,alice@example.com' }, root);
});

test('values cannot escape checkout or contain application credentials', t => {
  const { root, env } = fixture(t);
  const outside = mkdtempSync(resolve(tmpdir(), 'multica-ci-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(resolve(outside, 'values.yaml'), 'backend: {}');
  symlinkSync(resolve(outside, 'values.yaml'), resolve(root, 'ci/link.yaml'));
  assert.throws(() => validate({ ...env, VALUES_FILE: 'ci/link.yaml' }, root), /escapes the checkout/);
  for (const values of ['JWT_SECRET: do-not-print', 'OIDC_CLIENT_SECRET: do-not-print', 'redisUrl: redis://user:do-not-print@host:6379']) {
    writeFileSync(resolve(root, env.VALUES_FILE), values);
    assert.throws(() => validate(env, root), /Sensitive configuration/);
  }
});

test('metadata records immutable images and allowlisted hashes, not credentials or values', t => {
  const { root, env } = fixture(t);
  mkdirSync(resolve(root, 'artifacts'));
  for (const component of ['backend', 'frontend']) writeFileSync(resolve(root, `artifacts/${component}.digest`), `sha256:${'b'.repeat(64)}`);
  writeFileSync(resolve(root, 'artifacts/multica-0.1.0-test.tgz'), 'fake chart');
  writeFileSync(resolve(root, 'artifacts/multica-linux-amd64'), 'fake cli');
  const result = metadata({ ...env, JWT_SECRET: 'never-export-me', KUBECONFIG: '/private/credential' }, root);
  assert.match(result.images.backend, /@sha256:/);
  const json = readFileSync(resolve(root, 'artifacts/build-metadata.json'), 'utf8');
  assert.doesNotMatch(json, /never-export-me|KUBECONFIG|application-secret|replicas/);
  assert.match(readFileSync(resolve(root, 'artifacts/SHA256SUMS'), 'utf8'), /build-metadata\.json/);
  writeFileSync(resolve(root, 'artifacts/backend.digest'), 'latest');
  assert.throws(() => metadata(env, root), /Invalid backend image digest/);
});

function runFake(t, mode, override = {}) {
  const { root, env } = fixture(t);
  const bin = resolve(root, 'bin');
  mkdirSync(bin);
  const log = resolve(root, 'commands.log');
  for (const tool of ['helm', 'kubectl']) {
    writeFileSync(resolve(bin, tool), `#!/bin/sh\nprintf '%s %s\\n' '${tool}' "$*" >> "$FAKE_LOG"\ncase "$*" in *"$FAKE_FAIL"*) [ -z "$FAKE_FAIL" ] || exit 23;; esac\n`, { mode: 0o755 });
  }
  const result = spawnSync('sh', [resolve(ci, 'deploy.sh'), mode], {
    cwd: root, encoding: 'utf8', env: { ...process.env, ...env, PATH: `${bin}:${process.env.PATH}`, FAKE_LOG: log, FAKE_FAIL: '', ...override },
  });
  let commands = '';
  try { commands = readFileSync(log, 'utf8'); } catch { /* No command was authorized. */ }
  return { ...result, commands };
}

test('packaging validates and versions chart without contacting Kubernetes', t => {
  const result = runFake(t, 'package');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.commands, /helm lint/);
  assert.match(result.commands, /helm template/);
  assert.match(result.commands, /--version 0\.1\.0-aaaaaaaaaaaa-17 --app-version aaaaaaaaaaaa-17/);
  assert.doesNotMatch(result.commands, /kubectl|upgrade/);
  assert.equal(runFake(t, 'package', { FAKE_FAIL: 'lint' }).status, 23);
});

test('deployment is opt-in, waits for rollout and verifies static config and both health endpoints', t => {
  const denied = runFake(t, 'deploy');
  assert.equal(denied.status, 1);
  assert.equal(denied.commands, '');
  const result = runFake(t, 'deploy', { DEPLOY_PRODUCTION: 'true' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.commands, /get secret application-secret -o name/);
  assert.match(result.commands, /helm upgrade --install/);
  assert.match(result.commands, /--wait --timeout 15m/);
  assert.match(result.commands, /rollout status deployment\/multica-backend/);
  assert.match(result.commands, /rollout status deployment\/multica-frontend/);
  assert.match(result.commands, /--check-config/);
  assert.match(result.commands, /\/healthz/);
  assert.match(result.commands, /fetch\(/);
  assert.doesNotMatch(result.commands, /--atomic|rollback|create namespace|--reuse-values|jsonpath| -o yaml| -o json/);
  for (const failure of ['get secret', 'upgrade', 'rollout status', '--check-config', '/healthz', 'fetch(']) {
    assert.equal(runFake(t, 'deploy', { DEPLOY_PRODUCTION: 'true', FAKE_FAIL: failure }).status, 23, failure);
  }
});

test('Jenkins embedded shell programs pass POSIX syntax checks', () => {
  const pipeline = readFileSync(resolve(ci, 'InfraCommon-Prod-Multica.Jenkinsfile'), 'utf8');
  const scripts = [...pipeline.matchAll(/'''([^]*?)'''/g)].map(match => {
    // Triple-single-quoted Groovy strings decode escaped backslashes before stripIndent.
    const lines = match[1].replace(/\\\\/g, '\\').split('\n');
    const indent = Math.min(...lines.filter(line => line.trim()).map(line => line.match(/^ */)[0].length));
    return lines.map(line => line.slice(Math.min(indent, line.match(/^ */)[0].length))).join('\n').trim();
  }).filter(script => script.startsWith('#!'));
  assert.equal(scripts.length, 5);
  for (const script of scripts) {
    const result = spawnSync('sh', ['-n'], { input: script, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
});

test('Jenkins stages preserve SCM credentials, tests, approval and immutable dual images', () => {
  const pipeline = readFileSync(resolve(ci, 'InfraCommon-Prod-Multica.Jenkinsfile'), 'utf8');
  for (const required of ['checkout scm', 'checkoutInfo.GIT_COMMIT', 'disableConcurrentBuilds()', 'skipDefaultCheckout(true)',
    'bash scripts/test-go.sh --race', 'pnpm install --frozen-lockfile', "turbo typecheck lint test --filter='@multica/web...'",
    'Dockerfile.web', 'backend.digest', 'frontend.digest', "archiveArtifacts(", 'submitter:', "credentialsId: 'novadsp-sg-k8s'",
    "params.DEPLOY_PRODUCTION", 'sha256sum -c', 'GOOS=linux GOARCH=amd64']) assert.ok(pipeline.includes(required), required);
  assert.doesNotMatch(pipeline, /nova-dev|skipTests|--skip-tests|:latest|safe\.directory "\*"|catch\s*\(|--atomic/);
  assert.ok(pipeline.includes('submitter: env.PRODUCTION_APPROVERS'));
  assert.doesNotMatch(pipeline, /string\(name: 'PRODUCTION_APPROVERS'/);
  assert.ok(pipeline.indexOf("stage('Test and build')") < pipeline.indexOf("stage('Build and push images')"));
  assert.ok(pipeline.indexOf('archiveArtifacts(') < pipeline.indexOf("stage('Approve production')"));
});
