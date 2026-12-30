import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderResources, validateDeployment } from './k8s.mjs';

const components = new Set(['backend', 'frontend']);

export function validate(env) {
  if (!components.has(env.BUILD_COMPONENT)) throw new Error('Invalid BUILD_COMPONENT');
  if (!/^[a-f0-9]{40}$/.test(env.SOURCE_COMMIT ?? '') || !/^[1-9]\d*$/.test(env.BUILD_NUMBER ?? '') ||
      env.IMAGE_TAG !== `${env.SOURCE_COMMIT.slice(0, 12)}-${env.BUILD_NUMBER}`) {
    throw new Error('Image tag must identify the real checkout commit and build');
  }
  if (!/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(env.IMAGE_NAME ?? '')) throw new Error('Invalid IMAGE_NAME');
  if (!/^[a-z0-9.-]+(?::\d{1,5})?(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)+$/.test(env.IMAGE_REGISTRY ?? '')) {
    throw new Error('Invalid IMAGE_REGISTRY');
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(env.BRANCH_NAME ?? '') || env.BRANCH_NAME.includes('..') ||
      env.BRANCH_NAME.endsWith('/') || env.BRANCH_NAME.endsWith('.lock')) throw new Error('Invalid BRANCH_NAME');
  if (!['true', 'false'].includes(env.DEPLOY_PRODUCTION ?? 'false')) throw new Error('Invalid DEPLOY_PRODUCTION');
  if (env.DEPLOY_PRODUCTION === 'true') {
    validateDeployment(env);
    if (!/^[\w.@-]+(?:,[\w.@-]+)*$/.test(env.PRODUCTION_APPROVERS ?? '')) {
      throw new Error('Production deployment requires administrator-configured PRODUCTION_APPROVERS');
    }
    if (!(env.PRODUCTION_BRANCHES ?? '').split(',').map(value => value.trim()).includes(env.BRANCH_NAME)) {
      throw new Error('BRANCH_NAME is not an administrator-authorized production branch');
    }
    if (!/^[\w./-]+$/.test(env.KUBE_CREDENTIALS_ID ?? '')) throw new Error('Invalid KUBE_CREDENTIALS_ID');
    let server;
    try { server = new URL(env.KUBE_API_SERVER); } catch { throw new Error('Invalid KUBE_API_SERVER'); }
    if (server.protocol !== 'https:' || !server.hostname || server.username || server.password || server.search || server.hash ||
        (server.pathname !== '' && server.pathname !== '/')) throw new Error('Invalid KUBE_API_SERVER');
  }
}

export function metadata(env, root = process.cwd()) {
  validate(env);
  const artifacts = resolve(root, 'artifacts');
  const component = env.BUILD_COMPONENT;
  const digest = readFileSync(resolve(artifacts, `${component}.digest`), 'utf8').trim();
  if (!/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid image digest');
  const data = {
    component, commit: env.SOURCE_COMMIT, branch: env.BRANCH_NAME,
    buildNumber: env.BUILD_NUMBER, imageTag: env.IMAGE_TAG, builtAt: env.BUILD_DATE,
    image: `${env.IMAGE_REGISTRY}/${env.IMAGE_NAME}@${digest}`,
    deploymentRequested: env.DEPLOY_PRODUCTION === 'true',
  };
  if (data.deploymentRequested) data.target = { namespace: env.TARGET_NAMESPACE, application: env.APP_NAME };
  mkdirSync(artifacts, { recursive: true });
  writeFileSync(resolve(artifacts, 'build-metadata.json'), `${JSON.stringify(data, null, 2)}\n`);
  const files = [`${component}.digest`, 'build-metadata.json'];
  if (component === 'backend') {
    if (!existsSync(resolve(artifacts, 'multica-linux-amd64'))) throw new Error('Backend CLI artifact missing');
    files.push('multica-linux-amd64');
  }
  const hashes = files.sort().map(file => `${createHash('sha256').update(readFileSync(resolve(artifacts, file))).digest('hex')}  ${file}`);
  writeFileSync(resolve(artifacts, 'SHA256SUMS'), `${hashes.join('\n')}\n`);
  return data;
}

function privateDirectory(env) {
  if (!components.has(env.BUILD_COMPONENT) || !/^[1-9]\d*$/.test(env.BUILD_NUMBER ?? '') ||
      !env.WORKSPACE || !isAbsolute(env.WORKSPACE) || !env.DEPLOY_ROOT || !isAbsolute(env.DEPLOY_ROOT)) {
    throw new Error('Invalid private deployment workspace');
  }
  const workspace = resolve(env.WORKSPACE);
  const root = resolve(env.DEPLOY_ROOT);
  if (root === workspace || root.startsWith(workspace + '/')) throw new Error('Deployment inputs must stay outside the checkout');
  const expected = resolve(root, `multica-native-${env.BUILD_COMPONENT}-${env.BUILD_NUMBER}`);
  if (!env.DEPLOY_DIR || resolve(env.DEPLOY_DIR) !== expected) throw new Error('Invalid DEPLOY_DIR');
  return expected;
}

export function renderPrivate(env) {
  validate(env);
  if (env.DEPLOY_PRODUCTION !== 'true') throw new Error('Deployment is not authorized');
  const directory = privateDirectory(env);
  const resources = renderResources(env);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  const path = resolve(directory, 'manifest.json');
  writeFileSync(path, `${JSON.stringify(resources)}\n`, { mode: 0o600, flag: 'wx' });
  return path;
}

export function cleanup(env) {
  const directory = privateDirectory(env);
  const path = resolve(directory, 'manifest.json');
  if (existsSync(path)) unlinkSync(path);
  if (existsSync(directory)) rmdirSync(directory);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    switch (process.argv[2]) {
      case 'validate': validate(process.env); break;
      case 'metadata': metadata(process.env); break;
      case 'render': renderPrivate(process.env); break;
      case 'cleanup': cleanup(process.env); break;
      default: throw new Error('Usage: node ci/release.mjs validate|metadata|render|cleanup');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
