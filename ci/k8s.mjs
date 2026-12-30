import { isIP } from 'node:net';

const label = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const dns = value => value.length <= 253 && value.split('.').every(part => part.length <= 63 && label.test(part));
const fail = field => { throw new Error(`Invalid or missing ${field}`); };
const check = (condition, field) => { if (!condition) fail(field); };
const text = (env, field, fallback = '') => {
  const value = env[field] ?? fallback;
  check(typeof value === 'string', field);
  return value === '' ? fallback : value;
};
const required = (env, field) => {
  const value = text(env, field);
  check(value.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(value), field);
  return value;
};
const integer = (env, field, fallback, max, min = 1) => {
  const value = text(env, field, String(fallback));
  check(/^[0-9]+$/.test(value) && Number(value) >= min && Number(value) <= max, field);
  return Number(value);
};
const choice = (env, field, fallback, options) => {
  const value = text(env, field, fallback);
  check(options.includes(value), field);
  return value;
};
const boolean = (env, field, fallback) => choice(env, field, fallback, ['true', 'false']);
const resourceName = (env, field, fallback = '', optional = false) => {
  const value = text(env, field, fallback);
  check((optional && value === '') || dns(value), field);
  return value;
};
const hostname = (value, field) => {
  check(dns(value) && !isIP(value) && value.includes('.'), field);
  return value;
};
const host = (value, field) => {
  const bare = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
  check(isIP(bare) || (dns(bare) && !/^[0-9.]+$/.test(bare)), field);
  return isIP(bare) === 6 ? `[${bare}]` : bare;
};
const safeURL = (value, field, protocols) => {
  let url;
  try { url = new URL(value); } catch { fail(field); }
  check(/^[a-z]+:\/\//.test(value) && !/[\s\\]/.test(value) && protocols.includes(url.protocol) && url.hostname &&
    !value.split('/')[2].includes('@') && !url.username && !url.password && !value.includes('#') && !value.includes('?'), field);
  return url;
};
const quantity = (env, field, fallback) => {
  const value = text(env, field, fallback);
  const match = /^(\d+(?:\.\d*)?|\.\d+)([numkMGTPE]|[KMGTPE]i|[eE][+-]?\d+)?$/.exec(value);
  check(match, field);
  const suffix = match[2] ?? '';
  const powers = { n: 1e-9, u: 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18 };
  const factor = suffix.endsWith('i') ? 1024 ** ('KMGTPE'.indexOf(suffix[0]) + 1) :
    /^[eE][+-]?\d+$/.test(suffix) ? 10 ** Number(suffix.slice(1)) : powers[suffix] ?? 1;
  const number = Number(match[1]) * factor;
  check(Number.isFinite(number) && number > 0, field);
  return { value, number };
};

export function validateDeployment(env) {
  const component = choice(env, 'BUILD_COMPONENT', '', ['backend', 'frontend']);
  const namespace = required(env, 'TARGET_NAMESPACE');
  check(label.test(namespace) && namespace.length <= 63 && !['ops', 'default'].includes(namespace) &&
    !namespace.startsWith('kube-'), 'TARGET_NAMESPACE');
  const app = required(env, 'APP_NAME');
  check(label.test(app) && app.length <= 45, 'APP_NAME');
  const registry = required(env, 'IMAGE_REGISTRY');
  check(/^[a-z0-9.-]+(?::[0-9]+)?(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*$/.test(registry), 'IMAGE_REGISTRY');
  const registryHost = registry.split('/')[0];
  host(registryHost.split(':')[0], 'IMAGE_REGISTRY');
  if (registryHost.includes(':')) check(Number(registryHost.split(':')[1]) >= 1 && Number(registryHost.split(':')[1]) <= 65535, 'IMAGE_REGISTRY');
  const imageName = required(env, 'IMAGE_NAME');
  check(/^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*$/.test(imageName), 'IMAGE_NAME');
  const tag = required(env, 'IMAGE_TAG');
  check(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(tag), 'IMAGE_TAG');
  const port = integer(env, 'SERVER_PORT', component === 'backend' ? 8080 : 3000, 65535);
  const replicas = integer(env, 'REPLICAS', 1, 20);
  const cpuRequest = quantity(env, 'CPU_REQUEST', '100m');
  const cpuLimit = quantity(env, 'CPU_LIMIT', '1000m');
  const memoryRequest = quantity(env, 'MEMORY_REQUEST', '256Mi');
  const memoryLimit = quantity(env, 'MEMORY_LIMIT', '1Gi');
  check(cpuRequest.number <= cpuLimit.number, 'CPU_LIMIT');
  check(memoryRequest.number <= memoryLimit.number, 'MEMORY_LIMIT');
  const config = {
    component, namespace, app, image: `${registry}/${imageName}:${tag}`, port, replicas,
    rolloutTimeout: integer(env, 'ROLLOUT_TIMEOUT_SECONDS', 600, 3600),
    resources: { requests: { cpu: cpuRequest.value, memory: memoryRequest.value }, limits: { cpu: cpuLimit.value, memory: memoryLimit.value } },
    pullSecret: resourceName(env, 'IMAGE_PULL_SECRET'), tlsSecret: resourceName(env, 'TLS_SECRET_NAME'),
    ingressClass: resourceName(env, 'INGRESS_CLASS'), frontendDomain: hostname(required(env, 'FRONTEND_DOMAIN'), 'FRONTEND_DOMAIN'),
  };
  if (component === 'frontend') {
    config.apiBaseURL = text(env, 'API_BASE_URL', `http://${app}-backend:8080`);
    safeURL(config.apiBaseURL, 'API_BASE_URL', ['http:', 'https:']);
    return config;
  }
  config.backendDomain = hostname(required(env, 'BACKEND_DOMAIN'), 'BACKEND_DOMAIN');
  check(config.backendDomain !== config.frontendDomain, 'BACKEND_DOMAIN');
  config.postgresMode = choice(env, 'POSTGRES_MODE', 'external', ['external', 'builtin']);
  const pgName = `${app}-postgres`;
  const pgHost = text(env, 'POSTGRES_HOST', config.postgresMode === 'builtin' ? pgName : '');
  check(config.postgresMode !== 'builtin' || pgHost === pgName, 'POSTGRES_HOST');
  config.postgresHost = host(pgHost, 'POSTGRES_HOST');
  config.postgresPort = integer(env, 'POSTGRES_PORT', 5432, 65535);
  config.databaseStartupTimeout = integer(env, 'DATABASE_STARTUP_TIMEOUT_SECONDS', 180, 3600, 0);
  config.databaseConnectTimeout = integer(env, 'DATABASE_CONNECT_TIMEOUT_SECONDS', 5, 3600);
  for (const field of ['POSTGRES_DATABASE', 'POSTGRES_USER']) {
    const value = text(env, field, 'multica');
    check(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(value), field);
    config[field] = value;
  }
  const sslmode = choice(env, 'POSTGRES_SSLMODE', 'require', ['disable', 'prefer', 'require', 'verify-ca', 'verify-full', 'allow']);
  config.sslmode = config.postgresMode === 'builtin' ? 'disable' : sslmode;
  config.uploadsPVC = resourceName(env, 'UPLOADS_PVC_NAME', `${app}-backend-uploads`);
  config.uploadsSize = quantity(env, 'UPLOADS_SIZE', '5Gi').value;
  config.uploadsClass = resourceName(env, 'UPLOADS_STORAGE_CLASS', '', true);
  config.uploadsMode = choice(env, 'UPLOADS_ACCESS_MODE', 'ReadWriteOnce', ['ReadWriteOnce', 'ReadWriteMany']);
  check(replicas === 1 || config.uploadsMode === 'ReadWriteMany', 'UPLOADS_ACCESS_MODE');
  config.extraCA = resourceName(env, 'EXTRA_CA_CONFIGMAP', '', true);
  if (config.postgresMode === 'builtin') {
    config.postgresImage = text(env, 'POSTGRES_IMAGE', 'pgvector/pgvector:pg17');
    check(/^(?:[a-z0-9.-]+(?::\d+)?\/)?[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}|@sha256:[a-f0-9]{64})$/.test(config.postgresImage), 'POSTGRES_IMAGE');
    config.postgresSize = quantity(env, 'POSTGRES_STORAGE_SIZE', '10Gi').value;
    config.postgresClass = resourceName(env, 'POSTGRES_STORAGE_CLASS', '', true);
  }
  config.authProvider = choice(env, 'AUTH_PROVIDER', 'oidc', ['oidc', 'google']);
  config.authClientID = required(env, 'AUTH_CLIENT_ID');
  if (config.authProvider === 'oidc') {
    config.issuer = required(env, 'OIDC_ISSUER_URL');
    const url = safeURL(config.issuer, 'OIDC_ISSUER_URL', ['https:', 'http:']);
    check(url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'OIDC_ISSUER_URL');
  }
  config.redirect = text(env, 'AUTH_REDIRECT_URI', `https://${config.frontendDomain}/auth/callback`);
  const redirect = safeURL(config.redirect, 'AUTH_REDIRECT_URI', ['https:']);
  check(redirect.origin === `https://${config.frontendDomain}` && redirect.pathname === '/auth/callback', 'AUTH_REDIRECT_URI');
  config.allowSignup = boolean(env, 'ALLOW_SIGNUP', 'false');
  config.allowedEmails = text(env, 'ALLOWED_EMAILS');
  config.allowedDomains = text(env, 'ALLOWED_EMAIL_DOMAINS');
  const emails = config.allowedEmails.split(',').map(value => value.trim());
  const domains = config.allowedDomains.split(',').map(value => value.trim());
  if (config.allowedEmails) check(emails.every(value => /^[A-Za-z0-9.!#$%&'+/=?^_`{|}~-]+@[A-Za-z0-9.-]+$/.test(value) && dns(value.split('@')[1])), 'ALLOWED_EMAILS');
  if (config.allowedDomains) check(domains.every(value => dns(value) && value.includes('.')), 'ALLOWED_EMAIL_DOMAINS');
  check(config.allowSignup === 'false' || config.allowedEmails || config.allowedDomains, 'ALLOW_SIGNUP');
  config.redisCluster = boolean(env, 'REDIS_CLUSTER_MODE', 'false');
  config.vcsEnabled = boolean(env, 'VCS_ENABLED', 'true');
  const credentialFields = ['POSTGRES_PASSWORD', 'REDIS_URL', 'JWT_SECRET', 'AUTH_CLIENT_SECRET'];
  if (config.vcsEnabled === 'true') credentialFields.push('VCS_SECRET_KEY');
  for (const key of credentialFields) {
    const field = `${key}_CREDENTIALS_ID`;
    const value = text(env, field);
    check((!value && env.DEPLOY_PRODUCTION !== 'true') || /^[A-Za-z0-9_.\/-]+$/.test(value), field);
  }
  return config;
}

function secretData(env, config) {
  const data = {};
  for (const field of ['POSTGRES_PASSWORD', 'REDIS_URL', 'JWT_SECRET', 'AUTH_CLIENT_SECRET']) {
    const value = env[field];
    check(typeof value === 'string' && value.trim().length > 0 && !value.includes('\0'), field);
    data[field] = value;
  }
  check(!['multica-dev-secret-change-in-production', 'change-me-in-production'].includes(data.JWT_SECRET.trim()), 'JWT_SECRET');
  const rawRedis = data.REDIS_URL;
  const parts = /^(rediss?:\/\/)([^/?#]+)(\/[^?#]*)?$/.exec(rawRedis);
  check(parts && !/[\s\\]/.test(rawRedis), 'REDIS_URL');
  const at = parts[2].lastIndexOf('@');
  const auth = at >= 0 ? parts[2].slice(0, at + 1) : '';
  const hosts = parts[2].slice(at + 1).split(',');
  check(hosts.length === 1 || config.redisCluster === 'true', 'REDIS_URL');
  for (const address of hosts) {
    let url;
    try { url = new URL(`${parts[1]}${auth}${address}${parts[3] ?? ''}`); } catch { fail('REDIS_URL'); }
    host(url.hostname, 'REDIS_URL');
    check(!url.port || (/^\d+$/.test(url.port) && Number(url.port) >= 1 && Number(url.port) <= 65535), 'REDIS_URL');
    const db = url.pathname.replace(/^\//, '');
    check((db === '' || /^\d+$/.test(db)) && (config.redisCluster !== 'true' || db === '' || Number(db) === 0), 'REDIS_URL');
  }
  if (config.vcsEnabled === 'true') {
    const key = env.MULTICA_VCS_SECRET_KEY;
    check(typeof key === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(key) &&
      Buffer.from(key, 'base64').length === 32 && Buffer.from(key, 'base64').toString('base64') === key, 'MULTICA_VCS_SECRET_KEY');
    data.MULTICA_VCS_SECRET_KEY = key;
  }
  const database = new URL(`postgresql://${config.postgresHost}:${config.postgresPort}/${config.POSTGRES_DATABASE}`);
  database.username = config.POSTGRES_USER;
  // URL setters preserve literal percent signs; encode once to keep passwords lossless.
  try { database.password = encodeURIComponent(data.POSTGRES_PASSWORD); } catch { fail('POSTGRES_PASSWORD'); }
  database.searchParams.set('sslmode', config.sslmode);
  data.DATABASE_URL = database.toString();
  data[config.authProvider === 'oidc' ? 'OIDC_CLIENT_SECRET' : 'GOOGLE_CLIENT_SECRET'] = data.AUTH_CLIENT_SECRET;
  delete data.AUTH_CLIENT_SECRET;
  return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, Buffer.from(value).toString('base64')]));
}

export function renderResources(env) {
  const c = validateDeployment(env);
  const name = `${c.app}-${c.component}`;
  const labels = component => ({ 'app.kubernetes.io/name': c.app, 'app.kubernetes.io/component': component });
  const object = (kind, resourceName, body = {}, component = c.component) => ({
    apiVersion: kind === 'Deployment' ? 'apps/v1' : kind === 'Ingress' ? 'networking.k8s.io/v1' : 'v1',
    kind, metadata: { name: resourceName, namespace: c.namespace, labels: labels(component) }, ...body,
  });
  const pvc = (resourceName, size, storageClass, accessMode, component) => object('PersistentVolumeClaim', resourceName, {
    spec: { accessModes: [accessMode], resources: { requests: { storage: size } }, ...(storageClass ? { storageClassName: storageClass } : {}) },
  }, component);
  const service = (resourceName, port, component) => object('Service', resourceName, {
    spec: { type: 'ClusterIP', selector: labels(component), ports: [{ name: component === 'postgres' ? 'postgres' : 'http', port, targetPort: port }] },
  }, component);
  const deployment = (resourceName, pod, replicas, component, recreate = false) => object('Deployment', resourceName, {
    spec: { replicas, progressDeadlineSeconds: c.rolloutTimeout, ...(recreate ? { strategy: { type: 'Recreate' } } : {}), selector: { matchLabels: labels(component) },
      template: { metadata: { labels: labels(component) }, spec: { imagePullSecrets: [{ name: c.pullSecret }], ...pod } } },
  }, component);
  const ingress = object('Ingress', name, { spec: {
    ingressClassName: c.ingressClass, tls: [{ hosts: [c.component === 'frontend' ? c.frontendDomain : c.backendDomain], secretName: c.tlsSecret }],
    rules: [{ host: c.component === 'frontend' ? c.frontendDomain : c.backendDomain, http: { paths: [{ path: '/', pathType: 'Prefix', backend: { service: { name, port: { number: c.port } } } }] } }],
  } });
  const container = { name: c.component, image: c.image, imagePullPolicy: 'IfNotPresent', ports: [{ name: 'http', containerPort: c.port }], resources: c.resources };
  if (c.component === 'frontend') {
    const config = object('ConfigMap', `${name}-config`, { data: { PORT: String(c.port), HOSTNAME: '0.0.0.0', REMOTE_API_URL: c.apiBaseURL } });
    Object.assign(container, {
      envFrom: [{ configMapRef: { name: config.metadata.name } }],
      startupProbe: { httpGet: { path: '/login', port: c.port }, failureThreshold: 60, periodSeconds: 5, timeoutSeconds: 5 },
      readinessProbe: { httpGet: { path: '/login', port: c.port }, periodSeconds: 10, timeoutSeconds: 5 },
      livenessProbe: { httpGet: { path: '/login', port: c.port }, periodSeconds: 30, timeoutSeconds: 5 },
    });
    return { apiVersion: 'v1', kind: 'List', items: [config, deployment(name, { containers: [container] }, c.replicas, c.component), service(name, c.port, c.component), ingress] };
  }
  const prefix = c.authProvider === 'oidc' ? 'OIDC' : 'GOOGLE';
  const config = object('ConfigMap', `${name}-config`, { data: {
    APP_ENV: 'production', PORT: String(c.port), MULTICA_APP_URL: `https://${c.frontendDomain}`,
    FRONTEND_ORIGIN: `https://${c.frontendDomain}`, CORS_ALLOWED_ORIGINS: `https://${c.frontendDomain}`,
    LOCAL_UPLOAD_BASE_URL: `https://${c.backendDomain}`, ALLOW_SIGNUP: c.allowSignup,
    ALLOWED_EMAILS: c.allowedEmails, ALLOWED_EMAIL_DOMAINS: c.allowedDomains,
    REDIS_CLUSTER_MODE: c.redisCluster, MULTICA_VCS_INTEGRATION_ENABLED: c.vcsEnabled,
    MULTICA_DATABASE_STARTUP_TIMEOUT: `${c.databaseStartupTimeout}s`, MULTICA_DATABASE_CONNECT_TIMEOUT: `${c.databaseConnectTimeout}s`,
    POSTGRES_DB: c.POSTGRES_DATABASE, POSTGRES_USER: c.POSTGRES_USER,
    [`${prefix}_CLIENT_ID`]: c.authClientID, [`${prefix}_REDIRECT_URI`]: c.redirect,
    ...(c.issuer ? { OIDC_ISSUER_URL: c.issuer } : {}),
  } });
  const secret = object('Secret', `${name}-secrets`, { type: 'Opaque', data: secretData(env, c) });
  const envFrom = [{ configMapRef: { name: config.metadata.name } }, { secretRef: { name: secret.metadata.name } }];
  const caMount = { name: 'extra-ca-certs', mountPath: '/etc/multica/ca-certs', readOnly: true };
  const caEnv = [{ name: 'SSL_CERT_DIR', value: '/etc/ssl/certs:/etc/multica/ca-certs' }];
  const init = { name: 'check-config', image: c.image, imagePullPolicy: 'IfNotPresent', command: ['/app/server', '--check-config'], envFrom, resources: c.resources,
    ...(c.extraCA ? { env: caEnv, volumeMounts: [caMount] } : {}) };
  Object.assign(container, {
    envFrom, volumeMounts: [{ name: 'uploads', mountPath: '/app/data/uploads' }, ...(c.extraCA ? [caMount] : [])],
    ...(c.extraCA ? { env: caEnv } : {}),
    startupProbe: { httpGet: { path: '/healthz', port: c.port }, failureThreshold: Math.max(60, Math.ceil(c.databaseStartupTimeout / 10) + 6), periodSeconds: 10 },
    readinessProbe: { httpGet: { path: '/healthz', port: c.port }, initialDelaySeconds: 10, periodSeconds: 10 },
    livenessProbe: { httpGet: { path: '/health', port: c.port }, initialDelaySeconds: 30, periodSeconds: 30 },
  });
  const pod = { initContainers: [init], containers: [container], volumes: [
    { name: 'uploads', persistentVolumeClaim: { claimName: c.uploadsPVC } },
    ...(c.extraCA ? [{ name: 'extra-ca-certs', configMap: { name: c.extraCA } }] : []),
  ] };
  const items = [config, secret, pvc(c.uploadsPVC, c.uploadsSize, c.uploadsClass, c.uploadsMode, 'backend'),
    deployment(name, pod, c.replicas, 'backend', true), service(name, c.port, 'backend'), ingress];
  if (c.postgresMode === 'builtin') {
    const pg = `${c.app}-postgres`;
    const pgEnv = ['POSTGRES_DB', 'POSTGRES_USER'].map(key => ({ name: key, valueFrom: { configMapKeyRef: { name: config.metadata.name, key } } }));
    pgEnv.push({ name: 'POSTGRES_PASSWORD', valueFrom: { secretKeyRef: { name: secret.metadata.name, key: 'POSTGRES_PASSWORD' } } },
      { name: 'PGDATA', value: '/var/lib/postgresql/data/pgdata' });
    items.push(pvc(`${pg}-data`, c.postgresSize, c.postgresClass, 'ReadWriteOnce', 'postgres'),
      deployment(pg, { containers: [{ name: 'postgres', image: c.postgresImage, imagePullPolicy: 'IfNotPresent',
        args: ['-p', String(c.postgresPort)], ports: [{ name: 'postgres', containerPort: c.postgresPort }], env: pgEnv,
        volumeMounts: [{ name: 'data', mountPath: '/var/lib/postgresql/data' }],
        readinessProbe: { exec: { command: ['sh', '-c', `pg_isready -p ${c.postgresPort} -U "$POSTGRES_USER" -d "$POSTGRES_DB"`] }, initialDelaySeconds: 5, periodSeconds: 5 },
        resources: c.resources,
      }], volumes: [{ name: 'data', persistentVolumeClaim: { claimName: `${pg}-data` } }] }, 1, 'postgres', true),
      service(pg, c.postgresPort, 'postgres'));
  }
  return { apiVersion: 'v1', kind: 'List', items };
}
