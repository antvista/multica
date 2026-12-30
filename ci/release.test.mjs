import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { cleanup, metadata, renderPrivate, validate } from './release.mjs';

const ci = dirname(fileURLToPath(import.meta.url));
const jobs = ['Programads-Prod-AliyunSG-Dsp-Multica-Containers.Jenkinsfile', 'Programads-Prod-AliyunSG-Dsp-Multica-Frontend-Containers.Jenkinsfile'];
function fixture(t, component = 'backend', deploy = false) {
  const root = mkdtempSync(resolve(tmpdir(), 'multica-native-ci-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = resolve(root, 'source checkout');
  mkdirSync(workspace);
  const env = {
    BUILD_COMPONENT: component, WORKSPACE: workspace, DEPLOY_ROOT: resolve(root, 'memory volume'),
    BRANCH_NAME: 'master', SOURCE_COMMIT: 'a'.repeat(40), BUILD_NUMBER: '17', IMAGE_TAG: 'a'.repeat(12) + '-17',
    IMAGE_REGISTRY: 'registry.example.com/team', IMAGE_NAME: component === 'backend' ? 'multica-backend' : 'multica-web',
    BUILD_DATE: '2026-12-30T00:00:00Z', DEPLOY_PRODUCTION: String(deploy),
    TARGET_NAMESPACE: 'multica-prod', APP_NAME: 'multica', FRONTEND_DOMAIN: 'tasks.example.com', BACKEND_DOMAIN: 'api.example.com',
    IMAGE_PULL_SECRET: 'registry-auth', TLS_SECRET_NAME: 'application-tls', INGRESS_CLASS: 'nginx',
    SERVER_PORT: component === 'backend' ? '8080' : '3000', REPLICAS: '1', POSTGRES_MODE: 'external',
    POSTGRES_HOST: 'database.internal', POSTGRES_DATABASE: 'multica', POSTGRES_USER: 'multica', POSTGRES_PORT: '5432',
    AUTH_PROVIDER: 'oidc', AUTH_CLIENT_ID: 'fake-client', OIDC_ISSUER_URL: 'https://identity.example.com',
    VCS_ENABLED: 'false', POSTGRES_PASSWORD_CREDENTIALS_ID: 'pg-password', REDIS_URL_CREDENTIALS_ID: 'redis-url',
    JWT_SECRET_CREDENTIALS_ID: 'jwt-key', AUTH_CLIENT_SECRET_CREDENTIALS_ID: 'oidc-secret',
    KUBE_CREDENTIALS_ID: 'cluster-credential', KUBE_API_SERVER: 'https://cluster.example.com:6443',
    PRODUCTION_APPROVERS: 'release-operator', PRODUCTION_BRANCHES: 'master,release/stable',
  };
  env.DEPLOY_DIR = resolve(env.DEPLOY_ROOT, `multica-native-${component}-17`);
  return { root, workspace, env };
}
const secrets = {
  POSTGRES_PASSWORD: 'test-password@:/#%密钥', REDIS_URL: 'redis://:test-redis-secret@redis.internal:6379/0',
  JWT_SECRET: 'test-jwt-not-a-shipped-default', AUTH_CLIENT_SECRET: 'test-identity-secret',
};

for (const component of ['backend', 'frontend']) {
  test(`${component} build-only does not require database or cluster configuration`, t => {
    const { env } = fixture(t, component);
    const minimal = Object.fromEntries(['BUILD_COMPONENT', 'BRANCH_NAME', 'SOURCE_COMMIT', 'BUILD_NUMBER', 'IMAGE_TAG', 'IMAGE_NAME', 'IMAGE_REGISTRY', 'DEPLOY_PRODUCTION'].map(key => [key, env[key]]));
    validate(minimal);
    for (const [key, value] of [['IMAGE_TAG', 'latest'], ['SOURCE_COMMIT', 'unknown'], ['BRANCH_NAME', 'master;bad'], ['IMAGE_REGISTRY', 'https://registry.test/team'], ['BUILD_COMPONENT', 'all']]) {
      assert.throws(() => validate({ ...minimal, [key]: value }));
    }
  });

  test(`${component} metadata contains only its own image and artifacts`, t => {
    const { workspace, env } = fixture(t, component);
    const artifacts = resolve(workspace, 'artifacts');
    mkdirSync(artifacts);
    for (const name of ['backend', 'frontend']) writeFileSync(resolve(artifacts, `${name}.digest`), `sha256:${'b'.repeat(64)}`);
    writeFileSync(resolve(artifacts, 'multica-linux-amd64'), 'test CLI');
    writeFileSync(resolve(artifacts, 'manifest.json'), JSON.stringify(secrets));
    const result = metadata({ ...env, ...secrets, KUBECONFIG: '/private/config' }, workspace);
    assert.equal(result.component, component);
    assert.equal(result.deploymentRequested, false);
    assert.match(result.image, new RegExp(`${env.IMAGE_NAME}@sha256:`));
    const output = readFileSync(resolve(artifacts, 'build-metadata.json'), 'utf8');
    for (const value of Object.values(secrets)) assert.ok(!output.includes(value));
    assert.doesNotMatch(output, /KUBECONFIG|POSTGRES|CREDENTIALS|database.internal/);
    const hashes = readFileSync(resolve(artifacts, 'SHA256SUMS'), 'utf8');
    assert.match(hashes, new RegExp(`${component}\\.digest`));
    assert.ok(!hashes.includes(component === 'backend' ? 'frontend.digest' : 'backend.digest'));
    assert.ok(!hashes.includes('manifest.json'));
    assert.equal(hashes.includes('multica-linux-amd64'), component === 'backend');
  });
}

test('production requires public parameters and administrator-owned approval/branch policy', t => {
  const { env } = fixture(t, 'backend', true);
  validate(env);
  for (const key of ['TARGET_NAMESPACE', 'APP_NAME', 'TLS_SECRET_NAME', 'POSTGRES_HOST', 'POSTGRES_PASSWORD_CREDENTIALS_ID', 'JWT_SECRET_CREDENTIALS_ID', 'PRODUCTION_APPROVERS', 'PRODUCTION_BRANCHES', 'KUBE_CREDENTIALS_ID']) {
    assert.throws(() => validate({ ...env, [key]: '' }), undefined, key);
  }
  assert.throws(() => validate({ ...env, KUBE_API_SERVER: 'https://user:password@cluster.example.com' }), /KUBE_API_SERVER/);
  assert.throws(() => validate({ ...env, KUBE_API_SERVER: 'http://cluster.example.com' }), /KUBE_API_SERVER/);
  assert.throws(() => validate({ ...env, BRANCH_NAME: 'feature/unapproved' }), /authorized/);
});

for (const component of ['backend', 'frontend']) {
  test(`${component} private resources stay outside checkout and cleanup is bounded`, t => {
    const { workspace, env } = fixture(t, component, true);
    const path = renderPrivate({ ...env, ...secrets });
    assert.equal(path, resolve(env.DEPLOY_DIR, 'manifest.json'));
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(statSync(env.DEPLOY_DIR).mode & 0o777, 0o700);
    assert.ok(!path.startsWith(workspace + '/'));
    const resources = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(resources.kind, 'List');
    if (component === 'backend') {
      const data = resources.items.find(item => item.kind === 'Secret').data;
      const url = new URL(Buffer.from(data.DATABASE_URL, 'base64').toString());
      assert.equal(decodeURIComponent(url.password), secrets.POSTGRES_PASSWORD);
    } else {
      assert.equal(resources.items.length, 4);
      assert.ok(resources.items.every(item => item.metadata.name.startsWith('multica-frontend')));
      assert.ok(!JSON.stringify(resources).includes('POSTGRES_PASSWORD'));
    }
    const foreign = resolve(env.DEPLOY_DIR, 'unowned.txt');
    writeFileSync(foreign, 'keep');
    assert.throws(() => cleanup(env));
    assert.ok(existsSync(foreign));
    assert.ok(!existsSync(path));
    rmSync(foreign);
    cleanup(env);
    assert.ok(!existsSync(env.DEPLOY_DIR));
  });
}

test('private rendering rejects wrong directories, missing secrets and build-only use', t => {
  const { env, workspace } = fixture(t, 'backend', true);
  assert.throws(() => renderPrivate({ ...env, ...secrets, DEPLOY_DIR: resolve(workspace, 'private') }), /DEPLOY_DIR/);
  assert.throws(() => renderPrivate({ ...env, ...secrets, DEPLOY_ROOT: workspace }), /outside/);
  assert.throws(() => renderPrivate({ ...env, JWT_SECRET: '' }), /POSTGRES_PASSWORD|JWT_SECRET/);
  assert.throws(() => renderPrivate({ ...env, ...secrets, DEPLOY_PRODUCTION: 'false' }), /authorized/);
  assert.ok(!existsSync(env.DEPLOY_DIR));
});

function runFake(t, component, override = {}, failure = '') {
  const { root, env } = fixture(t, component, true);
  const actual = { ...env, ...override };
  mkdirSync(actual.DEPLOY_DIR, { recursive: true });
  writeFileSync(resolve(actual.DEPLOY_DIR, 'manifest.json'), '{"apiVersion":"v1","kind":"List","items":[]}');
  const bin = resolve(root, 'bin');
  mkdirSync(bin);
  const log = resolve(root, 'commands.log');
  writeFileSync(resolve(bin, 'kubectl'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$FAKE_LOG"\ncase "$*" in *"$FAKE_FAIL"*) [ -z "$FAKE_FAIL" ] || exit 23;; esac\n', { mode: 0o755 });
  writeFileSync(resolve(bin, 'helm'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
  const result = spawnSync('sh', [resolve(ci, 'deploy.sh'), 'deploy'], { cwd: env.WORKSPACE, encoding: 'utf8', env: { ...process.env, ...actual, PATH: `${bin}:${process.env.PATH}`, FAKE_LOG: log, FAKE_FAIL: failure } });
  const commands = existsSync(log) ? readFileSync(log, 'utf8') : '';
  return { ...result, commands };
}

for (const component of ['backend', 'frontend']) {
  test(`${component} native deployment updates and checks only that component`, t => {
    const result = runFake(t, component);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.commands, /apply --server-side --field-manager=multica-/);
    assert.match(result.commands, new RegExp(`rollout status deployment/multica-${component}`));
    assert.ok(!result.commands.includes(component === 'backend' ? 'multica-frontend' : 'multica-backend'));
    assert.doesNotMatch(result.commands, /helm|upgrade|rollback|delete|prune|--force-conflicts/);
    if (component === 'backend') { assert.match(result.commands, /--check-config/); assert.match(result.commands, /healthz/); }
    else assert.match(result.commands, /fetch\(/);
    for (const failure of ['get namespace', 'get secret', 'apply', 'rollout status', component === 'backend' ? '--check-config' : 'fetch(']) {
      assert.equal(runFake(t, component, {}, failure).status, 23, failure);
    }
    assert.equal(runFake(t, component, { DEPLOY_PRODUCTION: 'false' }).commands, '');
    assert.equal(runFake(t, component, { TARGET_NAMESPACE: 'default' }).commands, '');
  });
}

test('builtin mode waits for PostgreSQL without deleting or touching frontend', t => {
  const result = runFake(t, 'backend', { POSTGRES_MODE: 'builtin' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.commands, /rollout status deployment\/multica-postgres/);
  assert.doesNotMatch(result.commands, /frontend|delete|drop|reset/);
});

test('rollout timeout is configurable and invalid values fail before cluster access', t => {
  for (const component of ['backend', 'frontend']) {
    const result = runFake(t, component, { ROLLOUT_TIMEOUT_SECONDS: '1200', POSTGRES_MODE: 'builtin' });
    assert.equal(result.status, 0, result.stderr);
    const rollouts = result.commands.split('\n').filter(command => command.includes('rollout status'));
    assert.equal(rollouts.length, component === 'backend' ? 2 : 1);
    assert.ok(rollouts.every(command => command.endsWith('--timeout=1200s')));
    for (const value of ['0', '-1', '3601', '1.5', '10m']) {
      const invalid = runFake(t, component, { ROLLOUT_TIMEOUT_SECONDS: value });
      assert.notEqual(invalid.status, 0);
      assert.equal(invalid.commands, '');
    }
  }
});

test('Jenkins forms contain only core parameters and defaults preserve deployment configuration', t => {
  const common = ['BRANCH_NAME', 'DEPLOY_PRODUCTION', 'TARGET_NAMESPACE', 'FRONTEND_DOMAIN', 'INGRESS_CLASS', 'TLS_SECRET_NAME', 'IMAGE_PULL_SECRET'];
  const backend = ['BACKEND_DOMAIN', 'POSTGRES_HOST', 'POSTGRES_PORT', 'POSTGRES_DATABASE', 'POSTGRES_USER',
    'POSTGRES_PASSWORD_CREDENTIALS_ID', 'REDIS_URL_CREDENTIALS_ID', 'JWT_SECRET_CREDENTIALS_ID',
    'AUTH_PROVIDER', 'AUTH_CLIENT_ID', 'AUTH_CLIENT_SECRET_CREDENTIALS_ID', 'OIDC_ISSUER_URL', 'VCS_SECRET_KEY_CREDENTIALS_ID'];
  for (const [index, file] of jobs.entries()) {
    const component = index === 0 ? 'backend' : 'frontend';
    const source = readFileSync(resolve(ci, file), 'utf8');
    const fields = [...source.matchAll(/(?:string|booleanParam|choice)\(name: '([^']+)'/g)].map(match => match[1]);
    assert.deepEqual(fields.sort(), [...common, ...(component === 'backend' ? backend : [])].sort());
    for (const match of source.matchAll(/params\.([A-Z_]+)/g)) {
      assert.ok(fields.includes(match[1]), `${file} references removed parameter ${match[1]}`);
    }
    const block = /def defaults = \[([^]*?)\]/.exec(source);
    assert.ok(block, `${file} initializes defaults`);
    const defaults = Object.fromEntries([...block[1].matchAll(/([A-Z_]+): '([^']*)'/g)].map(match => [match[1], match[2]]));
    assert.equal(defaults.IMAGE_NAME, component === 'backend' ? 'multica-backend' : 'multica-web');
    assert.equal(defaults.SERVER_PORT, component === 'backend' ? '8080' : '3000');
    assert.equal(defaults.APP_NAME, 'multica');
    assert.equal(defaults.KUBE_CREDENTIALS_ID, 'novadsp-sg-k8s');
    assert.equal(defaults.KUBE_API_SERVER, 'https://172.25.240.35:6443');
    assert.equal(defaults.IMAGE_REGISTRY, 'nova-image-service-registry-vpc.ap-southeast-1.cr.aliyuncs.com/nova-inf');
    assert.ok(source.includes('defaults.each { key, value -> env[key] = env[key] ?: value }'));
    const { env } = fixture(t, component, true);
    const core = Object.fromEntries(fields.map(field => [field, field === 'VCS_SECRET_KEY_CREDENTIALS_ID' ? 'vcs-key' : env[field]]));
    const runtime = { ...defaults, ...core, BUILD_COMPONENT: component, SOURCE_COMMIT: env.SOURCE_COMMIT,
      BUILD_NUMBER: env.BUILD_NUMBER, IMAGE_TAG: env.IMAGE_TAG, PRODUCTION_APPROVERS: env.PRODUCTION_APPROVERS,
      PRODUCTION_BRANCHES: env.PRODUCTION_BRANCHES };
    assert.doesNotThrow(() => validate(runtime));
    assert.doesNotThrow(() => validate({ ...runtime, APP_NAME: 'custom-app', SERVER_PORT: '9090',
      VCS_ENABLED: 'false', VCS_SECRET_KEY_CREDENTIALS_ID: '', DATABASE_STARTUP_TIMEOUT_SECONDS: '0',
      REPLICAS: '2', UPLOADS_ACCESS_MODE: 'ReadWriteMany' }));
    assert.throws(() => validate({ ...runtime, ROLLOUT_TIMEOUT_SECONDS: '0' }), /ROLLOUT_TIMEOUT_SECONDS/);
  }
});

test('both Jenkinsfiles keep native tools, parameterization and production boundaries', () => {
  for (const [index, file] of jobs.entries()) {
    const source = readFileSync(resolve(ci, file), 'utf8');
    const component = index === 0 ? 'backend' : 'frontend';
    for (const required of ["name: 'BRANCH_NAME'", 'scm.userRemoteConfigs', 'info.GIT_COMMIT', "name: 'TARGET_NAMESPACE'", "name: 'TLS_SECRET_NAME'", 'credentialsId: env.KUBE_CREDENTIALS_ID', 'serverUrl: env.KUBE_API_SERVER', '${env.APP_NAME}', 'submitter: env.PRODUCTION_APPROVERS', 'node ci/release.mjs render', 'node ci/release.mjs cleanup', 'emptyDir: {medium: Memory}', `artifacts/${component}.digest`, 'params.DEPLOY_PRODUCTION']) {
      assert.ok(source.includes(required), `${file}: ${required}`);
    }
    assert.doesNotMatch(source, /\bhelm\b|HELM_VERSION|VALUES_FILE|skipTests|--skip-tests|:latest|deleteDir\(|--force-conflicts/);
    assert.ok(source.indexOf(`stage('Approve ${component} production')`) < source.indexOf(`stage('Deploy ${component} production')`));
    assert.ok(source.indexOf(`stage('Archive ${component}')`) < source.indexOf(`stage('Approve ${component} production')`));
    if (component === 'backend') {
      for (const field of ['POSTGRES_HOST', 'POSTGRES_PORT', 'POSTGRES_DATABASE', 'POSTGRES_USER', 'POSTGRES_PASSWORD_CREDENTIALS_ID', 'REDIS_URL_CREDENTIALS_ID', 'AUTH_CLIENT_SECRET_CREDENTIALS_ID']) assert.ok(source.includes(`name: '${field}'`));
      assert.ok(source.includes("if (env.VCS_ENABLED == 'true')"));
      assert.ok(source.includes('bash scripts/test-go.sh --race'));
      assert.ok(source.includes('withCredentials(bindings)'));
      assert.ok(!source.includes('Dockerfile.web') && !source.includes('artifacts/frontend.digest'));
    } else {
      assert.ok(source.includes('Dockerfile.web'));
      assert.ok(source.includes('pnpm install --frozen-lockfile'));
      assert.ok(source.includes("turbo typecheck lint test --filter='@multica/web...'"));
      assert.ok(!source.includes('POSTGRES_PASSWORD_CREDENTIALS_ID') && !source.includes('withCredentials('));
    }
    const scripts = [...source.matchAll(/'''([^]*?)'''/g)].map(match => {
      const lines = match[1].replace(/\\\\/g, '\\').split('\n');
      const indent = Math.min(...lines.filter(line => line.trim()).map(line => line.match(/^ */)[0].length));
      return lines.map(line => line.slice(Math.min(indent, line.match(/^ */)[0].length))).join('\n').trim();
    }).filter(script => script.startsWith('#!'));
    assert.equal(scripts.length, component === 'backend' ? 4 : 3);
    for (const script of scripts) assert.equal(spawnSync('sh', ['-n'], { input: script }).status, 0);
  }
});
