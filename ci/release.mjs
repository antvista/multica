import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';

export function validate(env, root = process.cwd()) {
  const name = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
  for (const key of ['TARGET_NAMESPACE', 'RELEASE_NAME', 'EXISTING_SECRET', 'IMAGE_PULL_SECRET']) {
    if (!name.test(env[key] ?? '') || env[key].length > 53) throw new Error(`Invalid required ${key}`);
  }
  if (['ops', 'default', 'kube-system', 'kube-public', 'kube-node-lease'].includes(env.TARGET_NAMESPACE)) {
    throw new Error('An independent Multica namespace is required');
  }
  for (const key of ['FRONTEND_DOMAIN', 'BACKEND_DOMAIN']) {
    if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(env[key] ?? '')) {
      throw new Error(`Invalid required ${key}`);
    }
  }
  if (env.FRONTEND_DOMAIN === env.BACKEND_DOMAIN) throw new Error('Frontend and API domains must be distinct');
  if (!/^[a-f0-9]{40}$/.test(env.SOURCE_COMMIT ?? '') || !/^\d+$/.test(env.BUILD_NUMBER ?? '') ||
      env.IMAGE_TAG !== `${env.SOURCE_COMMIT.slice(0, 12)}-${env.BUILD_NUMBER}`) {
    throw new Error('Image tag must identify the real checkout commit and build');
  }
  if (!/^[\w/-]+\.ya?ml$/.test(env.VALUES_FILE ?? '') || isAbsolute(env.VALUES_FILE) || env.VALUES_FILE.split('/').includes('..')) {
    throw new Error('VALUES_FILE must be a repository-relative YAML path');
  }
  const path = realpathSync(resolve(root, env.VALUES_FILE));
  const rel = relative(realpathSync(root), path);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('VALUES_FILE escapes the checkout');
  const values = readFileSync(path, 'utf8');
  if (/\b(?:JWT_SECRET|OIDC_CLIENT_SECRET|GOOGLE_CLIENT_SECRET|DATABASE_URL|POSTGRES_PASSWORD|RESEND_API_KEY|SMTP_PASSWORD|MULTICA_VCS_SECRET_KEY|MULTICA_DEV_VERIFICATION_CODE)\s*:/i.test(values) ||
      /(?:redis|rediss|postgres|postgresql):\/\/[^\s/]*@/i.test(values)) {
    throw new Error('Sensitive configuration must use the pre-created Secret, not VALUES_FILE');
  }
  if (env.DEPLOY_PRODUCTION === 'true' && !/^[\w.@-]+(?:,[\w.@-]+)*$/.test(env.PRODUCTION_APPROVERS ?? '')) {
    throw new Error('Deployment requires explicit authorized PRODUCTION_APPROVERS');
  }
}

export function metadata(env, root = process.cwd()) {
  validate(env, root);
  const artifacts = resolve(root, 'artifacts');
  const digests = Object.fromEntries(['backend', 'frontend'].map(component => {
    const digest = readFileSync(resolve(artifacts, `${component}.digest`), 'utf8').trim();
    if (!/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error(`Invalid ${component} image digest`);
    return [component, digest];
  }));
  const data = {
    commit: env.SOURCE_COMMIT,
    buildNumber: env.BUILD_NUMBER,
    imageTag: env.IMAGE_TAG,
    builtAt: env.BUILD_DATE,
    images: {
      backend: `${env.IMAGE_REGISTRY}/multica-backend@${digests.backend}`,
      frontend: `${env.IMAGE_REGISTRY}/multica-web@${digests.frontend}`,
    },
    valuesSha256: createHash('sha256').update(readFileSync(resolve(root, env.VALUES_FILE))).digest('hex'),
    target: { namespace: env.TARGET_NAMESPACE, release: env.RELEASE_NAME },
    // This records intent, not a successful deployment; no environment dump.
    deploymentRequested: env.DEPLOY_PRODUCTION === 'true',
  };
  writeFileSync(resolve(artifacts, 'build-metadata.json'), `${JSON.stringify(data, null, 2)}\n`);
  const files = readdirSync(artifacts).filter(file => /^(?:multica-[\w.-]+\.tgz|(?:backend|frontend)\.digest|multica-linux-amd64|build-metadata\.json)$/.test(file)).sort();
  const hashes = files.map(file => `${createHash('sha256').update(readFileSync(resolve(artifacts, file))).digest('hex')}  ${file}`);
  writeFileSync(resolve(artifacts, 'SHA256SUMS'), `${hashes.join('\n')}\n`);
  return data;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  try {
    if (process.argv[2] === 'validate') validate(process.env);
    else if (process.argv[2] === 'metadata') metadata(process.env);
    else throw new Error('Usage: node ci/release.mjs validate|metadata');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
