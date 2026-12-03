import fs from 'node:fs';
import path from 'node:path';
import { createConnection } from 'node:net';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import { DATA_DIR, WORKSPACE_ROOT } from './db.js';
import { dockerResourceName } from './engines/routes.js';
import { buildTailscaleSidecarCompose } from './tailscale.js';
import type { GeneratedGatewayBundle, Project, Service } from '../shared/types.js';

const execFileAsync = promisify(execFile);
const missingContainer = /No such (?:object|container)/i;

interface ContainerInfo {
  Id: string;
  State: {
    Status: string;
    ExitCode: number;
    Health?: { Status: string };
  };
  Config: { Labels?: Record<string, string> | null };
  NetworkSettings: {
    Ports?: Record<string, Array<{ HostPort: string }> | null> | null;
    Networks?: Record<string, { IPAddress?: string }> | null;
  };
}

export function containerStatus(container: ContainerInfo | null): Service['status'] {
  if (!container) return 'stopped';
  const { Status, ExitCode, Health } = container.State;
  if (Health?.Status === 'unhealthy' || Status === 'dead' || Status === 'restarting') return 'failed';
  if (Status === 'running') return Health?.Status === 'starting' ? 'deploying' : 'running';
  return ExitCode && ExitCode !== 137 && ExitCode !== 143 ? 'failed' : 'stopped';
}

export async function getDockerInfo(): Promise<{ available: boolean; version: string | null }> {
  try {
    const { stdout } = await runDocker(['info', '--format', '{{.ServerVersion}}'], { timeout: 3000 });
    return { available: true, version: stdout.trim() };
  } catch {
    return { available: false, version: null };
  }
}

async function runDocker(args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {}) {
  try {
    return await execFileAsync('docker', args, {
      timeout: 180_000,
      maxBuffer: 10 * 1024 * 1024,
      ...options,
    });
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const stderr = 'stderr' in error && typeof error.stderr === 'string' ? error.stderr.trim() : '';
    const reason = 'killed' in error && error.killed ? 'command timed out' : 'command failed';
    const detail = stderr || ('code' in error && error.code === 'ENOENT' ? 'Docker executable unavailable' : reason);
    throw new Error(`Docker ${args[0]}: ${detail}`);
  }
}

export async function inspectContainer(id: string): Promise<ContainerInfo | null> {
  try {
    const { stdout } = await runDocker(['container', 'inspect', '--', id], { timeout: 5000 });
    const [container] = JSON.parse(stdout) as ContainerInfo[];
    return container;
  } catch (error) {
    if (error instanceof Error && missingContainer.test(error.message)) return null;
    throw error;
  }
}

export async function findManagedContainers(...labels: string[]): Promise<ContainerInfo[]> {
  const { stdout } = await runDocker([
    'ps', '-aq', '--no-trunc', '--filter', 'label=managed-by=tailrail',
    ...labels.flatMap((label) => ['--filter', `label=${label}`]),
  ], { timeout: 5000 });
  const ids = stdout.trim().split(/\s+/).filter(Boolean);
  const containers = await Promise.all(ids.map(inspectContainer));
  return containers.filter((container): container is ContainerInfo => {
    const actual = container?.Config.Labels;
    return !!container && actual?.['managed-by'] === 'tailrail' && labels.every((selector) => {
      const [key, value] = selector.split('=');
      return actual[key] === value;
    });
  });
}

async function ensureProjectNetwork(projectId: string): Promise<string> {
  const name = dockerResourceName(projectId);
  const { stdout } = await runDocker(['network', 'ls', '-q', '--filter', `name=^${name}$`]);
  if (!stdout.trim()) {
    await runDocker(['network', 'create', '--label', 'managed-by=tailrail',
      '--label', `tailrail.project=${projectId}`, name]);
  }
  return name;
}

export async function reconcileServiceNetwork(service: Service, container: ContainerInfo): Promise<number> {
  const network = await ensureProjectNetwork(service.projectId);
  if (!container.NetworkSettings.Networks?.[network]) {
    await runDocker(['network', 'connect', '--alias', dockerResourceName(service.id), network, container.Id]);
  }
  const published = Object.entries(container.NetworkSettings.Ports ?? {})
    .find(([, bindings]) => bindings?.some((binding) => Number(binding.HostPort) === service.hostPort));
  return published ? Number(published[0].split('/')[0]) : service.internalPort;
}

export async function removeContainerIfExists(id: string): Promise<void> {
  try {
    await runDocker(['rm', '-f', '--', id]);
  } catch (error) {
    if (!(error instanceof Error) || !missingContainer.test(error.message)) throw error;
  }
}

export async function getContainerLogs(containerId: string, tail = 150): Promise<string> {
  try {
    const { stdout, stderr } = await runDocker(['logs', '--tail', String(tail), '--', containerId], { timeout: 5000 });
    return [stdout, stderr].filter(Boolean).join('\n').trim() || '(no container output yet)';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

async function awaitContainer(id: string, probe?: (container: ContainerInfo) => Promise<void>) {
  const start = Date.now();
  let detail = '';
  while (Date.now() - start < 30_000) {
    const container = await inspectContainer(id);
    const status = containerStatus(container);
    if (status === 'stopped' || status === 'failed') break;
    if (container && status === 'running' && Date.now() - start > 500) {
      try {
        if (probe) await probe(container);
        return;
      } catch (error) {
        detail = error instanceof Error ? error.message : String(error);
      }
    }
    await setTimeout(250);
  }
  const logs = await getContainerLogs(id, 20);
  throw new Error(`Container did not become ready${detail ? `: ${detail}` : ''}\n${logs}`);
}

interface PackageJson {
  main?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

function readText(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/** An nginx server block that serves /usr/share/nginx/html on the service port, with SPA fallback. */
function nginxStaticConfig(internalPort: number): string {
  const lines = [
    'server {',
    `  listen ${internalPort};`,
    '  root /usr/share/nginx/html;',
    '  index index.html;',
    '  location / { try_files $uri $uri/ /index.html; }',
    '}',
  ];
  return `RUN printf '%s\\n' ${lines.map((line) => `'${line}'`).join(' ')} > /etc/nginx/conf.d/default.conf`;
}

function nodeDockerfile(dirPath: string, internalPort: number): string {
  const pkg = readJson<PackageJson>(path.join(dirPath, 'package.json')) ?? {};
  const scripts = pkg.scripts ?? {};
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const exists = (file: string) => fs.existsSync(path.join(dirPath, file));
  const pm = exists('pnpm-lock.yaml') ? 'pnpm' : exists('yarn.lock') ? 'yarn' : 'npm';
  const install = pm === 'pnpm'
    ? 'RUN corepack enable && (pnpm install --frozen-lockfile || pnpm install --no-frozen-lockfile)'
    : pm === 'yarn'
      ? 'RUN corepack enable && (yarn install --frozen-lockfile || yarn install)'
      : `RUN ${exists('package-lock.json') ? 'npm ci || npm install' : 'npm install'}`;
  const run = (script: string) => (pm === 'npm' ? `npm run ${script}` : `${pm} run ${script}`);
  const header = `FROM node:22-alpine${scripts.build ? ' AS build' : ''}
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=true
WORKDIR /app
COPY . .
${install}
${scripts.build ? `RUN ${run('build')}\n` : ''}`;

  // Vite single-page apps without a server runtime are built and served as static files.
  const serverDeps = ['express', 'fastify', 'hono', 'koa', '@nestjs/core', 'next', 'nuxt', '@remix-run/serve',
    '@react-router/serve', '@sveltejs/adapter-node', '@astrojs/node'];
  const start = scripts.start?.trim() ?? '';
  const viteOnlyStart = !start || /^vite(?:\s+preview)?(?:\s|$)/.test(start);
  if ('vite' in deps && scripts.build && viteOnlyStart && !serverDeps.some((dep) => dep in deps)) {
    return `${header}
FROM nginx:alpine
COPY --from=build /app/dist /usr/share/nginx/html
${nginxStaticConfig(internalPort)}
EXPOSE ${internalPort}
`;
  }

  let cmd: string;
  if (start) {
    cmd = pm === 'npm' ? '["npm", "start"]' : `["${pm}", "run", "start"]`;
  } else {
    const entry = pkg.main && exists(pkg.main) ? pkg.main
      : ['server.js', 'server.mjs', 'index.js', 'index.mjs', 'app.js', 'main.js', 'src/index.js', 'src/server.js']
        .find(exists) ?? (scripts.build ? 'dist/index.js' : pkg.main || 'index.js');
    cmd = `["node", ${JSON.stringify(entry)}]`;
  }
  return `${header}ENV NODE_ENV=production PORT=${internalPort} HOST=0.0.0.0 HOSTNAME=0.0.0.0
EXPOSE ${internalPort}
CMD ${cmd}
`;
}

function pythonDockerfile(dirPath: string, internalPort: number): string {
  const exists = (file: string) => fs.existsSync(path.join(dirPath, file));
  const requirements = exists('requirements.txt');
  const manifest = (readText(path.join(dirPath, 'requirements.txt')) + '\n' + readText(path.join(dirPath, 'pyproject.toml'))).toLowerCase();
  const dep = (name: string) => new RegExp(`(^|[\\s"'\\[,])${name}(?![a-z0-9_-])`, 'm').test(manifest);
  const install = requirements
    ? 'RUN pip install --no-cache-dir -r requirements.txt'
    : 'RUN pip install --no-cache-dir uv && uv pip install --system -r pyproject.toml';

  const asgiModule = ['main.py', 'app.py', 'app/main.py', 'src/main.py', 'server.py']
    .find((file) => exists(file) && /\bapp\s*=\s*(?:FastAPI|Starlette)\(/.test(readText(path.join(dirPath, file))));
  let extra = '';
  let command: string;
  if (exists('manage.py') && dep('django')) {
    command = 'python manage.py runserver 0.0.0.0:${PORT}';
  } else if (asgiModule || dep('fastapi')) {
    if (!dep('uvicorn') && !/fastapi\[(?:standard|all)\]/.test(manifest)) extra = 'RUN pip install --no-cache-dir uvicorn\n';
    const module = (asgiModule ?? (exists('app.py') ? 'app.py' : 'main.py')).replace(/\.py$/, '').replace(/\//g, '.');
    command = `uvicorn ${module}:app --host 0.0.0.0 --port \${PORT}`;
  } else if (dep('streamlit')) {
    const script = ['app.py', 'main.py', 'streamlit_app.py'].find(exists) ?? 'app.py';
    command = `streamlit run ${script} --server.address 0.0.0.0 --server.port \${PORT}`;
  } else if (dep('flask') && exists('app.py')) {
    command = 'flask --app app run --host 0.0.0.0 --port ${PORT}';
  } else {
    const script = ['app.py', 'main.py', 'server.py', '__main__.py'].find(exists) ?? 'main.py';
    command = `python ${script}`;
  }
  return `FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=${internalPort}
WORKDIR /app
COPY . .
${install}
${extra}EXPOSE ${internalPort}
CMD ["sh", "-c", ${JSON.stringify(command)}]
`;
}

function goDockerfile(dirPath: string, internalPort: number): string {
  let target = '.';
  if (!fs.existsSync(path.join(dirPath, 'main.go'))) {
    const cmdDir = path.join(dirPath, 'cmd');
    const mains = fs.existsSync(cmdDir)
      ? fs.readdirSync(cmdDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(cmdDir, entry.name, 'main.go')))
        .map((entry) => entry.name)
      : [];
    if (mains.length) target = `./cmd/${mains.find((name) => name === path.basename(dirPath)) ?? mains[0]}`;
  }
  return `FROM golang:1.23-alpine AS build
ENV CGO_ENABLED=0 GOTOOLCHAIN=auto
WORKDIR /src
COPY . .
RUN go mod download
RUN go build -trimpath -ldflags="-s -w" -o /out/app ${target}

FROM alpine:3.20
RUN apk add --no-cache ca-certificates tzdata
WORKDIR /app
COPY --from=build /out/app /app/app
ENV PORT=${internalPort}
EXPOSE ${internalPort}
CMD ["/app/app"]
`;
}

export function autoDockerfileForDir(dirPath: string, internalPort: number): string {
  const exists = (file: string) => fs.existsSync(path.join(dirPath, file));
  if (exists('package.json')) return nodeDockerfile(dirPath, internalPort);
  if (exists('requirements.txt') || exists('pyproject.toml')) return pythonDockerfile(dirPath, internalPort);
  if (exists('go.mod')) return goDockerfile(dirPath, internalPort);
  if (exists('index.html')) {
    return `FROM nginx:alpine
COPY . /usr/share/nginx/html
${nginxStaticConfig(internalPort)}
EXPOSE ${internalPort}
`;
  }
  return `FROM node:22-alpine
WORKDIR /app
COPY . .
ENV PORT=${internalPort}
EXPOSE ${internalPort}
CMD ["node", "server.mjs"]
`;
}

async function buildServiceImage(service: Service, onLog: (line: string) => void): Promise<string> {
  if (service.sourceType === 'image') return service.sourceRef;

  const buildDir = path.join(DATA_DIR, 'builds');
  fs.mkdirSync(buildDir, { recursive: true });
  const scratch = fs.mkdtempSync(path.join(buildDir, service.id + '-'));
  try {
    let context = scratch;
    if (service.sourceType === 'inline') {
      for (const [file, content] of Object.entries(service.inlineFiles ?? {})) {
        const target = path.join(scratch, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content);
      }
    } else if (service.sourceType === 'local') {
      context = path.resolve(WORKSPACE_ROOT, service.sourceRef);
      if (!fs.statSync(context, { throwIfNoEntry: false })?.isDirectory()) {
        throw new Error(`Local directory does not exist: ${context}`);
      }
    } else {
      onLog(`[git] Cloning repository${service.gitBranch ? ` (branch ${service.gitBranch})` : ''}...`);
      const branchArgs = service.gitBranch ? ['--branch', service.gitBranch] : [];
      try {
        await execFileAsync('git', ['clone', '--depth', '1', ...branchArgs, '--', service.sourceRef, context], {
          timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        });
      } catch {
        throw new Error(`Git clone failed. Check the repository URL${service.gitBranch ? `, branch "${service.gitBranch}"` : ''} and credentials.`);
      }
    }

    let dockerfile = path.join(context, 'Dockerfile');
    if (!fs.existsSync(dockerfile)) {
      dockerfile = path.join(scratch, 'Dockerfile.tailrail');
      fs.writeFileSync(dockerfile, autoDockerfileForDir(context, service.internalPort));
      onLog('[docker] No Dockerfile found; generated one from the project layout');
    }
    const tag = `tailrail/service-${service.id.replace('_', '-')}:latest`;
    onLog(`[docker] Building image ${tag}...`);
    const result = await runDocker(['build', '-t', tag, '-f', dockerfile, context]);
    for (const output of [result.stdout, result.stderr]) if (output.trim()) onLog(output.trim());
    return tag;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

export async function deployServiceContainer(opts: {
  project: Project;
  service: Service;
  resolvedEnv: Record<string, string>;
  onLog: (line: string) => void;
}): Promise<{ containerId: string; sidecarContainerId: string | null }> {
  const { project, service, resolvedEnv, onLog } = opts;
  const sidecar = service.exposureMode === 'tailscale-sidecar';
  const authKey = resolvedEnv.TS_AUTHKEY || process.env.TS_AUTHKEY;
  if (sidecar && !authKey) throw new Error('Tailscale sidecar requires TS_AUTHKEY');
  const image = await buildServiceImage(service, onLog);

  // Prepare the replacement before touching the running service.
  if (service.sourceType === 'image') {
    try {
      await runDocker(['image', 'inspect', '--', image]);
    } catch (error) {
      if (!(error instanceof Error) || !/No such image/i.test(error.message)) throw error;
      await runDocker(['pull', '--', image]);
    }
  }

  if (service.containerId) await removeContainerIfExists(service.containerId);
  if (service.sidecarContainerId) await removeContainerIfExists(service.sidecarContainerId);

  const labels = ['--label', 'managed-by=tailrail', '--label', `tailrail.project=${project.id}`,
    '--label', `tailrail.service=${service.id}`];
  if (sidecar) {
    const stack = `tailrail-${service.id.replace('_', '-')}`;
    const dir = path.join(DATA_DIR, 'stacks', service.id);
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true, mode: 0o700 });
    const { composeYaml, serveJson } = buildTailscaleSidecarCompose({
      serviceId: service.id,
      tailscaleHostname: service.tailscaleHostname,
      imageOrBuild: { image },
      internalPort: service.internalPort,
      env: resolvedEnv,
    });
    fs.writeFileSync(path.join(dir, 'docker-compose.yml'), composeYaml, { mode: 0o600 });
    fs.writeFileSync(path.join(dir, 'config', 'serve.json'), serveJson);
    const compose = (args: string[]) => runDocker(['compose', '-p', stack, ...args], {
      cwd: dir, env: { ...process.env, TS_AUTHKEY: authKey }, timeout: 120_000,
    });
    try {
      onLog(`[tailscale] Starting sidecar stack for ${service.tailscaleHostname}...`);
      await compose(['up', '-d', '--force-recreate']);
      const [app, ts] = await Promise.all([compose(['ps', '-q', 'app']), compose(['ps', '-q', 'tailscale'])]);
      const containerId = app.stdout.trim();
      const sidecarContainerId = ts.stdout.trim();
      if (!containerId || !sidecarContainerId) throw new Error('Sidecar stack did not start');
      await Promise.all([
        awaitContainer(containerId),
        awaitContainer(sidecarContainerId, async () => {
          await runDocker(['exec', sidecarContainerId, 'tailscale', 'ip'], { timeout: 3000 });
        }),
      ]);
      return { containerId, sidecarContainerId };
    } catch (error) {
      await compose(['down']).catch((cleanupError) => onLog(String(cleanupError)));
      throw error;
    }
  }

  const name = dockerResourceName(service.id);
  const network = await ensureProjectNetwork(project.id);
  const args = ['create', '--name', name, '--restart', 'unless-stopped',
    '--network', network,
    '--add-host', 'host.docker.internal:host-gateway', ...labels];
  if (service.hostPort) {
    const bind = service.kind === 'database' ? '' : '127.0.0.1:';
    args.push('-p', `${bind}${service.hostPort}:${service.internalPort}`);
  }
  for (const [key, value] of Object.entries(resolvedEnv)) args.push('--env', `${key}=${value}`);
  const { stdout } = await runDocker([...args, '--', image]);
  const containerId = stdout.trim();
  try {
    onLog(`[docker] Starting ${image} on port ${service.hostPort ?? 'internal'}:${service.internalPort}...`);
    await runDocker(['start', containerId]);
    await awaitContainer(containerId, async (container) => {
      const target = container.NetworkSettings.Networks?.[network]?.IPAddress;
      if (!target) throw new Error('Container is missing its Docker network address');
      await probePort(target, service.internalPort);
    });
    return { containerId, sidecarContainerId: null };
  } catch (error) {
    await removeContainerIfExists(containerId).catch((cleanupError) => onLog(String(cleanupError)));
    throw error;
  }
}

async function probePort(host: string, port: number) {
  await new Promise<void>((resolve, reject) => {
    const socket = createConnection({ host, port });
    socket.once('connect', () => { socket.destroy(); resolve(); });
    socket.once('error', reject);
    socket.setTimeout(1000, () => socket.destroy(new Error(`Port ${port} is not responding`)));
  });
}

export async function writeAndDeployGateway(opts: {
  project: Project;
  bundle: GeneratedGatewayBundle;
  deployContainer: boolean;
}): Promise<{ containerId: string | null; log: string }> {
  const { project, bundle, deployContainer } = opts;
  const digest = createHash('sha256').update(JSON.stringify(bundle.files)).digest('hex').slice(0, 16);
  const engineDir = path.join(DATA_DIR, 'gateways', project.id, bundle.engine);
  const dir = path.join(engineDir, digest);
  fs.mkdirSync(engineDir, { recursive: true });
  if (!fs.existsSync(dir)) {
    const scratch = fs.mkdtempSync(path.join(engineDir, '.config-'));
    // Nginx workers run without root privileges and must be able to read the catalog.
    fs.chmodSync(scratch, 0o755);
    try {
      for (const [file, content] of Object.entries(bundle.files)) {
        const target = path.join(scratch, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content);
      }
      fs.renameSync(scratch, dir);
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }

  if (!deployContainer) {
    return { containerId: project.gatewayContainerId, log: `Generated ${bundle.engine} configuration in ${dir}` };
  }

  const previous = project.gatewayContainerId ? await inspectContainer(project.gatewayContainerId) : null;
  if (containerStatus(previous) === 'running' && previous?.Config.Labels?.['tailrail.config'] === digest
      && previous.NetworkSettings.Networks?.[dockerResourceName(project.id)]) {
    return { containerId: previous.Id, log: `${bundle.engine} gateway is up to date` };
  }
  const name = `tailrail-gw-${project.slug}-${randomUUID().slice(0, 8)}`;
  const port = String(project.gatewayPort);
  const network = await ensureProjectNetwork(project.id);
  const args = ['create', '--name', name, '--restart', 'unless-stopped',
    '--network', network,
    '--add-host', 'host.docker.internal:host-gateway',
    '-p', `${port}:${port}`,
    '--label', 'managed-by=tailrail',
    '--label', `tailrail.project=${project.id}`,
    '--label', `tailrail.engine=${bundle.engine}`,
    '--label', `tailrail.config=${digest}`,
  ];
  if (bundle.engine === 'nginx') {
    args.push('--mount', `type=bind,source=${dir},target=/etc/tailrail,readonly`,
      'nginx:alpine', 'nginx', '-c', '/etc/tailrail/nginx.conf', '-g', 'daemon off;');
  } else {
    const image = `tailrail/gateway-${project.id.replace('_', '-')}:latest`;
    await runDocker(['build', '-t', image, '--label', 'managed-by=tailrail',
      '--label', `tailrail.project=${project.id}`, dir]);
    args.push('--env', `PORT=${port}`, image);
  }

  const { stdout } = await runDocker(args);
  const id = stdout.trim();
  const wasRunning = previous?.State.Status === 'running' || previous?.State.Status === 'restarting';
  try {
    if (previous && wasRunning) await runDocker(['stop', '--time', '2', previous.Id]);
    await runDocker(['start', id]);
    await awaitContainer(id, async () => {
      const res = await fetch(`http://127.0.0.1:${port}/_health`, { signal: AbortSignal.timeout(1000) });
      const health = await res.json() as { ok?: boolean; engine?: string };
      if (!res.ok || health.ok !== true || health.engine !== bundle.engine) throw new Error('Gateway health check failed');
    });
  } catch (error) {
    await removeContainerIfExists(id).catch((cleanupError) => console.error(cleanupError));
    if (previous && wasRunning) {
      await runDocker(['start', previous.Id]).catch((restoreError) => console.error(restoreError));
    }
    throw error;
  }
  if (previous) await removeContainerIfExists(previous.Id).catch((error) => console.error(error));
  return { containerId: id, log: `${bundle.engine} gateway running on port ${port} (${id.slice(0, 12)})` };
}

const ignorableNetworkError = /not found|No such network|has active endpoints|in use/i;

/** Best-effort removal of a project's Docker network; missing or still-attached networks are ignored. */
export async function removeProjectNetwork(projectId: string): Promise<void> {
  try {
    await runDocker(['network', 'rm', dockerResourceName(projectId)], { timeout: 15_000 });
  } catch (error) {
    if (!(error instanceof Error) || !ignorableNetworkError.test(error.message)) throw error;
  }
}

/**
 * Stops and removes every Docker resource TailRail created for a project: service and sidecar containers,
 * sidecar compose stacks, gateway containers, built images and the project network.
 * Each step is best-effort so one stale resource cannot block deleting the rest.
 */
export async function removeProjectResources(opts: {
  project: Project;
  services: Array<Pick<Service, 'id' | 'containerId' | 'sidecarContainerId'>>;
  onLog?: (line: string) => void;
}): Promise<void> {
  const { project, services } = opts;
  const log = opts.onLog ?? (() => undefined);
  const attempt = async (label: string, run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (error) {
      log(`[cleanup] ${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const containerIds = new Set<string>();
  if (project.gatewayContainerId) containerIds.add(project.gatewayContainerId);
  for (const service of services) {
    const stackDir = path.join(DATA_DIR, 'stacks', service.id);
    if (fs.existsSync(path.join(stackDir, 'docker-compose.yml'))) {
      await attempt(`compose down ${service.id}`, () => runDocker(
        ['compose', '-p', `tailrail-${service.id.replace('_', '-')}`, 'down', '--remove-orphans'],
        { cwd: stackDir, env: { ...process.env, TS_AUTHKEY: process.env.TS_AUTHKEY || 'unused' }, timeout: 120_000 },
      ));
    }
    if (service.containerId) containerIds.add(service.containerId);
    if (service.sidecarContainerId) containerIds.add(service.sidecarContainerId);
    await attempt(`find containers for ${service.id}`, async () => {
      for (const container of await findManagedContainers(`tailrail.service=${service.id}`)) containerIds.add(container.Id);
    });
  }
  await attempt('find project containers', async () => {
    for (const container of await findManagedContainers(`tailrail.project=${project.id}`)) containerIds.add(container.Id);
  });

  for (const id of containerIds) await attempt(`remove container ${id.slice(0, 12)}`, () => removeContainerIfExists(id));
  await attempt('remove network', () => removeProjectNetwork(project.id));

  const images = [
    `tailrail/gateway-${project.id.replace('_', '-')}:latest`,
    ...services.map((service) => `tailrail/service-${service.id.replace('_', '-')}:latest`),
  ];
  for (const image of images) {
    await attempt(`remove image ${image}`, async () => {
      try {
        await runDocker(['image', 'rm', '-f', '--', image], { timeout: 30_000 });
      } catch (error) {
        if (!(error instanceof Error) || !/No such image/i.test(error.message)) throw error;
      }
    });
  }
}

/** Removes generated gateway configuration and sidecar stack files for a project. */
export function removeProjectFiles(projectId: string, serviceIds: string[]): void {
  for (const dir of [path.join(DATA_DIR, 'gateways', projectId), ...serviceIds.map((id) => path.join(DATA_DIR, 'stacks', id))]) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
