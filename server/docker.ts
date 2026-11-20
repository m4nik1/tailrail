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

function autoDockerfileForDir(dirPath: string, internalPort: number): string {
  if (fs.existsSync(path.join(dirPath, 'package.json'))) {
    return `FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY . .
EXPOSE ${internalPort}
ENV PORT=${internalPort}
CMD ["npm", "start"]
`;
  }
  if (fs.existsSync(path.join(dirPath, 'requirements.txt'))) {
    return `FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
EXPOSE ${internalPort}
CMD ["python", "app.py"]
`;
  }
  return `FROM node:22-alpine
WORKDIR /app
COPY . .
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
      onLog('[git] Cloning repository...');
      try {
        await execFileAsync('git', ['clone', '--depth', '1', '--', service.sourceRef, context], {
          timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        });
      } catch {
        throw new Error('Git clone failed. Check the repository URL and credentials.');
      }
    }

    let dockerfile = path.join(context, 'Dockerfile');
    if (!fs.existsSync(dockerfile)) {
      dockerfile = path.join(scratch, 'Dockerfile');
      fs.writeFileSync(dockerfile, autoDockerfileForDir(context, service.internalPort));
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
