import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDeployment, renderResources } from './k8s.mjs';

const common = {
  BUILD_COMPONENT: 'backend', TARGET_NAMESPACE: 'multica-prod', APP_NAME: 'multica',
  IMAGE_REGISTRY: 'registry.example.com/team', IMAGE_NAME: 'multica-backend', IMAGE_TAG: 'abc123-4',
  IMAGE_PULL_SECRET: 'registry-auth', TLS_SECRET_NAME: 'multica-tls', INGRESS_CLASS: 'nginx',
  FRONTEND_DOMAIN: 'multica.example.com', BACKEND_DOMAIN: 'api.example.com',
  POSTGRES_HOST: 'database.internal', AUTH_CLIENT_ID: 'fake-client', OIDC_ISSUER_URL: 'https://identity.example.com',
};
const secrets = {
  POSTGRES_PASSWORD: 'fake-password', REDIS_URL: 'rediss://:fake-password@redis.internal:6379/0',
  JWT_SECRET: 'fake-test-jwt-not-a-shipped-default', AUTH_CLIENT_SECRET: 'fake-client-secret',
  MULTICA_VCS_SECRET_KEY: Buffer.alloc(32, 7).toString('base64'),
};
const backend = (extra = {}) => ({ ...common, ...secrets, ...extra });
const frontend = (extra = {}) => ({ ...common, BUILD_COMPONENT: 'frontend', IMAGE_NAME: 'multica-web', ...extra });
const find = (list, kind, name) => list.items.find(item => item.kind === kind && (!name || item.metadata.name === name));

test('public validation works without bound secrets', () => {
  assert.doesNotThrow(() => validateDeployment(common));
  assert.doesNotThrow(() => validateDeployment(frontend({ POSTGRES_HOST: undefined, AUTH_CLIENT_ID: undefined, BACKEND_DOMAIN: undefined })));
});

test('external backend does not create PostgreSQL resources', () => {
  const list = renderResources(backend());
  assert.equal(list.kind, 'List');
  assert.equal(list.apiVersion, 'v1');
  assert.equal(list.items.length, 6);
  assert.ok(list.items.every(item => !item.metadata.name.includes('-postgres')));
  const secret = find(list, 'Secret');
  assert.equal(secret.metadata.name, 'multica-backend-secrets');
  assert.equal(secret.stringData, undefined);
  const url = new URL(Buffer.from(secret.data.DATABASE_URL, 'base64').toString());
  assert.equal(url.hostname, 'database.internal');
  assert.equal(url.searchParams.get('sslmode'), 'require');
});

for (const [field, value] of [
  ['BUILD_COMPONENT', 'all'], ['TARGET_NAMESPACE', ''], ['TARGET_NAMESPACE', 'ops'],
  ['TARGET_NAMESPACE', 'default'], ['TARGET_NAMESPACE', 'kube-custom'], ['TARGET_NAMESPACE', 'Bad'],
  ['APP_NAME', ''], ['APP_NAME', 'x'.repeat(46)], ['APP_NAME', 'bad.name'],
  ['IMAGE_REGISTRY', 'https://registry.example.com'], ['IMAGE_REGISTRY', 'host:99999'],
  ['IMAGE_NAME', '../backend'], ['IMAGE_TAG', 'bad tag'], ['IMAGE_PULL_SECRET', ''],
  ['TLS_SECRET_NAME', ''], ['INGRESS_CLASS', ''], ['FRONTEND_DOMAIN', 'https://web.example.com'],
  ['BACKEND_DOMAIN', common.FRONTEND_DOMAIN], ['SERVER_PORT', '0'], ['SERVER_PORT', '65536'],
  ['SERVER_PORT', '3.5'], ['REPLICAS', '0'], ['REPLICAS', '21'], ['REPLICAS', '1.5'],
  ['CPU_REQUEST', '-1'], ['CPU_REQUEST', 'wat'], ['CPU_REQUEST', '1K'], ['CPU_LIMIT', '10m'], ['MEMORY_LIMIT', '1Mi'],
  ['MEMORY_REQUEST', 'NaN'], ['UPLOADS_SIZE', '0Gi'], ['UPLOADS_SIZE', '5GB'],
  ['UPLOADS_ACCESS_MODE', 'ReadOnlyMany'], ['UPLOADS_STORAGE_CLASS', '../local'],
  ['EXTRA_CA_CONFIGMAP', 'bad/name'], ['POSTGRES_MODE', 'native'], ['POSTGRES_HOST', ''],
  ['POSTGRES_HOST', 'user@db'], ['POSTGRES_HOST', 'db:5432'], ['POSTGRES_HOST', '999.999.1.1'],
  ['POSTGRES_PORT', 'no'], ['POSTGRES_DATABASE', 'db/name'], ['POSTGRES_USER', '用户名'],
  ['POSTGRES_SSLMODE', 'unsafe'], ['AUTH_PROVIDER', 'password'], ['AUTH_CLIENT_ID', ''],
  ['OIDC_ISSUER_URL', 'http://identity.example.com'], ['OIDC_ISSUER_URL', 'https://u:p@identity.example.com'],
  ['OIDC_ISSUER_URL', 'https://identity.example.com?token=fake'], ['OIDC_ISSUER_URL', 'https://identity.example.com#fake'],
  ['AUTH_REDIRECT_URI', 'https://other.example.com/auth/callback'], ['AUTH_REDIRECT_URI', 'http://multica.example.com/auth/callback'],
  ['AUTH_REDIRECT_URI', 'https://multica.example.com/other'], ['AUTH_REDIRECT_URI', 'https://multica.example.com/auth/callback?auth=fake'],
  ['ALLOW_SIGNUP', 'True'], ['ALLOW_SIGNUP', 'true'], ['ALLOWED_EMAILS', '*@example.com'],
  ['ALLOWED_EMAIL_DOMAINS', '*'], ['REDIS_CLUSTER_MODE', '1'], ['VCS_ENABLED', 'yes'],
]) {
  test(`reject invalid public ${field}: ${value || '(empty)'}`, () => {
    assert.throws(() => validateDeployment({ ...common, [field]: value }), new RegExp(field));
  });
}

test('typed ports, replicas and quantity values propagate to resources', () => {
  const list = renderResources(backend({ SERVER_PORT: '8081', REPLICAS: '2', UPLOADS_ACCESS_MODE: 'ReadWriteMany',
    CPU_REQUEST: '0.2', CPU_LIMIT: '2', MEMORY_REQUEST: '512Mi', MEMORY_LIMIT: '2Gi',
    UPLOADS_PVC_NAME: 'shared-uploads', UPLOADS_SIZE: '12Gi', UPLOADS_STORAGE_CLASS: 'shared' }));
  const dep = find(list, 'Deployment');
  assert.equal(dep.spec.replicas, 2);
  assert.equal(dep.spec.template.spec.containers[0].ports[0].containerPort, 8081);
  assert.equal(find(list, 'Service').spec.ports[0].port, 8081);
  assert.equal(find(list, 'Ingress').spec.rules[0].http.paths[0].backend.service.port.number, 8081);
  assert.deepEqual(dep.spec.template.spec.containers[0].resources.requests, { cpu: '0.2', memory: '512Mi' });
  const pvc = find(list, 'PersistentVolumeClaim');
  assert.equal(pvc.metadata.name, 'shared-uploads');
  assert.equal(pvc.spec.storageClassName, 'shared');
  assert.deepEqual(pvc.spec.accessModes, ['ReadWriteMany']);
  assert.equal(pvc.spec.resources.requests.storage, '12Gi');
  assert.throws(() => validateDeployment({ ...common, REPLICAS: '2' }), /UPLOADS_ACCESS_MODE/);
});

test('database timing is parameterized and rollout deadlines match the configured wait', () => {
  for (const [extra, startup, connect, rollout] of [
    [{}, 180, 5, 600],
    [{ DATABASE_STARTUP_TIMEOUT_SECONDS: '900', DATABASE_CONNECT_TIMEOUT_SECONDS: '7', ROLLOUT_TIMEOUT_SECONDS: '1200' }, 900, 7, 1200],
    [{ DATABASE_STARTUP_TIMEOUT_SECONDS: '0' }, 0, 5, 600],
  ]) {
    const list = renderResources(backend({ POSTGRES_MODE: 'builtin', POSTGRES_HOST: '', ...extra }));
    const config = find(list, 'ConfigMap').data;
    assert.equal(config.MULTICA_DATABASE_STARTUP_TIMEOUT, `${startup}s`);
    assert.equal(config.MULTICA_DATABASE_CONNECT_TIMEOUT, `${connect}s`);
    for (const deployment of list.items.filter(item => item.kind === 'Deployment')) {
      assert.equal(deployment.spec.progressDeadlineSeconds, rollout);
    }
    const probe = find(list, 'Deployment', 'multica-backend').spec.template.spec.containers[0].startupProbe;
    assert.ok(probe.failureThreshold * probe.periodSeconds >= startup + 60);
  }
  for (const field of ['DATABASE_STARTUP_TIMEOUT_SECONDS', 'DATABASE_CONNECT_TIMEOUT_SECONDS', 'ROLLOUT_TIMEOUT_SECONDS']) {
    for (const value of ['-1', '1.5', '10m', '3601']) {
      assert.throws(() => validateDeployment({ ...common, [field]: value }), new RegExp(field));
    }
  }
  for (const field of ['DATABASE_CONNECT_TIMEOUT_SECONDS', 'ROLLOUT_TIMEOUT_SECONDS']) {
    assert.throws(() => validateDeployment({ ...common, [field]: '0' }), new RegExp(field));
  }
});

test('builtin PostgreSQL has one Recreate replica, PVC and matching custom port', () => {
  const password = 'fake@:/#密码%?';
  const list = renderResources(backend({ POSTGRES_MODE: 'builtin', POSTGRES_HOST: '', POSTGRES_PORT: '5544',
    POSTGRES_PASSWORD: password, POSTGRES_STORAGE_SIZE: '20Gi', POSTGRES_STORAGE_CLASS: 'local', POSTGRES_SSLMODE: 'verify-full' }));
  assert.equal(list.items.length, 9);
  const dep = find(list, 'Deployment', 'multica-postgres');
  assert.equal(dep.spec.replicas, 1);
  assert.equal(dep.spec.strategy.type, 'Recreate');
  const container = dep.spec.template.spec.containers[0];
  assert.equal(container.image, 'pgvector/pgvector:pg17');
  assert.deepEqual(container.args, ['-p', '5544']);
  assert.equal(container.ports[0].containerPort, 5544);
  assert.match(container.readinessProbe.exec.command[2], /pg_isready -p 5544/);
  assert.equal(container.env.find(item => item.name === 'PGDATA').value, '/var/lib/postgresql/data/pgdata');
  assert.deepEqual(container.env.find(item => item.name === 'POSTGRES_PASSWORD').valueFrom.secretKeyRef,
    { name: 'multica-backend-secrets', key: 'POSTGRES_PASSWORD' });
  assert.equal(find(list, 'Service', 'multica-postgres').spec.ports[0].port, 5544);
  const pvc = find(list, 'PersistentVolumeClaim', 'multica-postgres-data');
  assert.equal(pvc.spec.resources.requests.storage, '20Gi');
  assert.equal(pvc.spec.storageClassName, 'local');
  const data = find(list, 'Secret').data;
  const url = new URL(Buffer.from(data.DATABASE_URL, 'base64').toString());
  assert.equal(decodeURIComponent(url.password), password);
  assert.equal(url.hostname, 'multica-postgres');
  assert.equal(url.port, '5544');
  assert.equal(url.searchParams.get('sslmode'), 'disable');
  assert.equal(Buffer.from(data.POSTGRES_PASSWORD, 'base64').toString(), password);
  for (const extra of [{ POSTGRES_HOST: 'external' }, { POSTGRES_STORAGE_SIZE: '-1Gi' },
    { POSTGRES_STORAGE_CLASS: 'bad/name' }, { POSTGRES_IMAGE: 'bad image' }]) {
    assert.throws(() => validateDeployment({ ...common, POSTGRES_MODE: 'builtin', POSTGRES_HOST: '', ...extra }), /POSTGRES_/);
  }
});

test('external database host supports IPv4 and IPv6 without localhost fallback', () => {
  for (const value of ['192.0.2.10', '2001:db8::10', '[2001:db8::10]']) {
    const list = renderResources(backend({ POSTGRES_HOST: value, POSTGRES_PASSWORD: 'fake@:/#密码' }));
    const url = new URL(Buffer.from(find(list, 'Secret').data.DATABASE_URL, 'base64').toString());
    assert.equal(url.hostname, value.includes(':') ? '[2001:db8::10]' : value);
    assert.equal(decodeURIComponent(url.password), 'fake@:/#密码');
  }
});

test('frontend only produces its own four resources and no secrets or backend configuration', () => {
  const list = renderResources(frontend({ ...secrets, POSTGRES_HOST: 'bad@host', AUTH_CLIENT_ID: '',
    POSTGRES_MODE: 'builtin', REPLICAS: '3', SERVER_PORT: '3001' }));
  assert.equal(list.items.length, 4);
  assert.deepEqual(list.items.map(item => item.kind), ['ConfigMap', 'Deployment', 'Service', 'Ingress']);
  assert.ok(list.items.every(item => item.metadata.name.startsWith('multica-frontend')));
  assert.deepEqual(find(list, 'ConfigMap').data, { PORT: '3001', HOSTNAME: '0.0.0.0', REMOTE_API_URL: 'http://multica-backend:8080' });
  const dep = find(list, 'Deployment');
  assert.equal(dep.spec.replicas, 3);
  assert.equal(dep.spec.progressDeadlineSeconds, 600);
  const container = dep.spec.template.spec.containers[0];
  assert.equal(container.image, 'registry.example.com/team/multica-web:abc123-4');
  for (const probe of ['startupProbe', 'readinessProbe', 'livenessProbe']) {
    assert.deepEqual(container[probe].httpGet, { path: '/login', port: 3001 });
    assert.equal(container[probe].timeoutSeconds, 5);
  }
  assert.equal(dep.spec.template.spec.initContainers, undefined);
  const json = JSON.stringify(list);
  for (const field of ['DATABASE_URL', 'POSTGRES_PASSWORD', 'REDIS_URL', 'JWT_SECRET', 'multica-backend-secrets', 'multica-postgres']) assert.ok(!json.includes(field));
});

for (const value of ['http://backend.internal:8080', 'https://api.example.com/v1']) {
  test(`frontend accepts API URL ${value}`, () => assert.doesNotThrow(() => renderResources(frontend({ API_BASE_URL: value }))));
}
for (const value of ['file:///secret', 'https:api.example.com', 'https://@api.example.com', 'https://user:fake@api.example.com', 'https://api.example.com?auth=fake', 'https://api.example.com#fake', 'https://api.example.com?', 'https://api.example.com#']) {
  test('frontend rejects unsafe API URL without echoing it', () => {
    assert.throws(() => validateDeployment(frontend({ API_BASE_URL: value })), error => error.message.includes('API_BASE_URL') && !error.message.includes(value));
  });
}

test('identity provider names and controlled signup are mapped to backend config', () => {
  const list = renderResources(backend({ AUTH_PROVIDER: 'google', OIDC_ISSUER_URL: '', ALLOW_SIGNUP: 'true',
    ALLOWED_EMAILS: 'one@example.com, two@example.com', ALLOWED_EMAIL_DOMAINS: 'example.com', VCS_ENABLED: 'false' }));
  const data = find(list, 'ConfigMap').data;
  assert.equal(data.GOOGLE_CLIENT_ID, 'fake-client');
  assert.equal(data.GOOGLE_REDIRECT_URI, 'https://multica.example.com/auth/callback');
  assert.equal(data.APP_ENV, 'production');
  assert.equal(data.ALLOW_SIGNUP, 'true');
  assert.equal(data.OIDC_CLIENT_ID, undefined);
  assert.equal(data.MULTICA_VCS_INTEGRATION_ENABLED, 'false');
  const secret = find(list, 'Secret').data;
  assert.ok(secret.GOOGLE_CLIENT_SECRET);
  assert.equal(secret.OIDC_CLIENT_SECRET, undefined);
  assert.equal(secret.MULTICA_VCS_SECRET_KEY, undefined);
  for (const issuer of ['http://localhost:9000', 'http://127.0.0.1:9000', 'http://[::1]:9000']) {
    assert.doesNotThrow(() => validateDeployment({ ...common, OIDC_ISSUER_URL: issuer }));
  }
});

test('production validation requires credentials IDs but never actual secret values', () => {
  const env = { ...common, DEPLOY_PRODUCTION: 'true' };
  const fields = ['POSTGRES_PASSWORD', 'REDIS_URL', 'JWT_SECRET', 'AUTH_CLIENT_SECRET', 'VCS_SECRET_KEY'];
  for (const field of fields) env[`${field}_CREDENTIALS_ID`] = `fake-${field.toLowerCase()}`;
  assert.doesNotThrow(() => validateDeployment(env));
  for (const field of fields) {
    assert.throws(() => validateDeployment({ ...env, [`${field}_CREDENTIALS_ID`]: '' }), new RegExp(`${field}_CREDENTIALS_ID`));
    assert.throws(() => validateDeployment({ ...env, [`${field}_CREDENTIALS_ID`]: 'bad id' }), new RegExp(`${field}_CREDENTIALS_ID`));
  }
  assert.doesNotThrow(() => validateDeployment({ ...env, VCS_ENABLED: 'false', VCS_SECRET_KEY_CREDENTIALS_ID: '' }));
});

for (const [field, value] of [
  ['POSTGRES_PASSWORD', ''], ['REDIS_URL', ''], ['JWT_SECRET', ''], ['AUTH_CLIENT_SECRET', ''],
  ['JWT_SECRET', 'change-me-in-production'], ['JWT_SECRET', 'multica-dev-secret-change-in-production'],
  ['REDIS_URL', 'https://redis.internal'], ['REDIS_URL', 'redis://:fake@redis.internal/1#auth'],
  ['REDIS_URL', 'redis://:fake@redis.internal:99999/0'], ['REDIS_URL', 'redis://:fake@redis.internal/not-db'],
  ['MULTICA_VCS_SECRET_KEY', 'fake-invalid-key'], ['MULTICA_VCS_SECRET_KEY', Buffer.alloc(31).toString('base64')],
]) {
  test(`render rejects invalid bound ${field} without leaking values`, () => {
    assert.throws(() => renderResources(backend({ [field]: value })), error => {
      assert.match(error.message, new RegExp(field));
      if (value) assert.ok(!error.message.includes(value));
      assert.ok(!error.message.includes(secrets.POSTGRES_PASSWORD));
      return true;
    });
  });
}

test('Redis cluster mode requires db zero and supports multiple seed hosts', () => {
  const redis = 'rediss://:fake@redis-1.internal:6379,redis-2.internal:6379/0';
  assert.doesNotThrow(() => renderResources(backend({ REDIS_CLUSTER_MODE: 'true', REDIS_URL: redis })));
  assert.throws(() => renderResources(backend({ REDIS_URL: redis })), /REDIS_URL/);
  assert.throws(() => renderResources(backend({ REDIS_CLUSTER_MODE: 'true', REDIS_URL: 'redis://redis.internal/1' })), /REDIS_URL/);
  assert.doesNotThrow(() => renderResources(backend({ REDIS_URL: 'redis://[2001:db8::20]:6379/2' })));
});

test('backend init, entrypoint, probes, existing secret refs and CA wiring are correct', () => {
  const list = renderResources(backend({ EXTRA_CA_CONFIGMAP: 'corporate-ca', SERVER_PORT: '9090' }));
  const pod = find(list, 'Deployment').spec.template.spec;
  assert.deepEqual(pod.imagePullSecrets, [{ name: 'registry-auth' }]);
  const init = pod.initContainers[0];
  const container = pod.containers[0];
  assert.deepEqual(init.command, ['/app/server', '--check-config']);
  assert.equal(container.command, undefined);
  assert.equal(container.args, undefined);
  assert.deepEqual(container.envFrom, [{ configMapRef: { name: 'multica-backend-config' } }, { secretRef: { name: 'multica-backend-secrets' } }]);
  assert.deepEqual(init.envFrom, container.envFrom);
  assert.equal(container.startupProbe.httpGet.path, '/healthz');
  assert.equal(container.readinessProbe.httpGet.path, '/healthz');
  assert.equal(container.livenessProbe.httpGet.path, '/health');
  for (const probe of ['startupProbe', 'readinessProbe', 'livenessProbe']) assert.equal(container[probe].httpGet.port, 9090);
  for (const item of [init, container]) {
    assert.deepEqual(item.env, [{ name: 'SSL_CERT_DIR', value: '/etc/ssl/certs:/etc/multica/ca-certs' }]);
    assert.ok(item.volumeMounts.some(mount => mount.name === 'extra-ca-certs' && mount.readOnly));
  }
  assert.ok(pod.volumes.some(volume => volume.configMap?.name === 'corporate-ca'));
  assert.ok(!list.items.some(item => item.kind === 'Job'));
  assert.equal(find(list, 'Ingress').spec.tls[0].secretName, 'multica-tls');
  assert.equal(list.items.filter(item => item.kind === 'Secret').length, 1);
  const data = find(list, 'ConfigMap').data;
  for (const field of ['DATABASE_URL', 'REDIS_URL', 'JWT_SECRET', 'POSTGRES_PASSWORD', 'OIDC_CLIENT_SECRET', 'AUTH_CLIENT_SECRET', 'MULTICA_VCS_SECRET_KEY']) assert.equal(data[field], undefined);
  const secret = find(list, 'Secret').data;
  assert.deepEqual(Object.keys(secret).sort(), ['DATABASE_URL', 'JWT_SECRET', 'MULTICA_VCS_SECRET_KEY', 'OIDC_CLIENT_SECRET', 'POSTGRES_PASSWORD', 'REDIS_URL']);
});

test('every resource is namespaced and JSON roundtrips without input mutation', () => {
  for (const env of [backend(), backend({ POSTGRES_MODE: 'builtin', POSTGRES_HOST: '' }), frontend()]) {
    const snapshot = structuredClone(env);
    const list = renderResources(env);
    assert.deepEqual(JSON.parse(JSON.stringify(list)), list);
    assert.ok(list.items.every(item => item.metadata.namespace === 'multica-prod'));
    assert.deepEqual(env, snapshot);
  }
});
