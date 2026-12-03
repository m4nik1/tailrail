import { store, type StoredService } from './db.js';
import {
  containerStatus,
  deployServiceContainer,
  findManagedContainers,
  getContainerLogs,
  getDockerInfo,
  inspectContainer,
  reconcileServiceNetwork,
  removeContainerIfExists,
  removeProjectFiles,
  removeProjectResources,
  writeAndDeployGateway,
} from './docker.js';
import { normalizeGitHubUrl } from './github.js';
import { generateNginxGateway } from './engines/nginx.js';
import { generateNitroGateway } from './engines/nitro.js';
import { urlHost } from './engines/routes.js';
import { eventBus } from './events.js';
import { withProjectLock } from './project-lock.js';
import { getTailscaleStatus } from './tailscale.js';
import { port, RequestError, validateServiceSource } from './validation.js';
import type {
  AgentConfig,
  GatewayEngine,
  GeneratedGatewayBundle,
  Project,
  ProjectServiceSummary,
  ProjectSummary,
  ProjectType,
  Service,
  TailscaleStatus,
} from '../shared/types.js';

export const SERVER_PORT = port.parse(Number(process.env.TAILRAIL_PORT || 4242));

type ServiceAction = 'start' | 'stop' | 'restart' | 'redeploy' | 'delete';
type ServicePatch = Partial<Pick<Service, 'name' | 'posX' | 'posY' | 'env' | 'gatewayEngine'
  | 'exposureMode' | 'tailscaleHostname' | 'internalPort' | 'agentConfig' | 'gitBranch'>>;

export interface ProjectSettingsPatch {
  name?: string;
  description?: string;
  environment?: Project['environment'];
  projectType?: ProjectType;
  githubUrl?: string | null;
  githubBranch?: string | null;
}

interface ServiceInput extends ServicePatch {
  projectId: string;
  name: string;
  kind?: Service['kind'];
  sourceType?: Service['sourceType'];
  sourceRef?: string;
  inlineFiles?: Service['inlineFiles'];
  triggeredBy?: string;
  startContainer?: boolean;
  connectToServiceIds?: string[];
  selectProjectGateway?: GatewayEngine;
}

function getProject(id: string): Project {
  const project = store.getProject(id);
  if (!project) throw new RequestError(`Project not found: ${id}`, 404);
  return project;
}

function getService(id: string): StoredService {
  const service = store.getService(id);
  if (!service) throw new RequestError(`Service not found: ${id}`, 404);
  return service;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function computePublicUrl(
  project: Project,
  service: Pick<Service, 'slug' | 'kind' | 'exposureMode' | 'tailscaleHostname' | 'hostPort'>,
  ts: TailscaleStatus,
): string {
  const host = ts.online ? urlHost(ts.selfTailscaleIp) : '127.0.0.1';
  if (service.kind === 'database') return `tcp://${host}:${service.hostPort ?? 5432}`;
  if (service.exposureMode === 'tailscale-sidecar') {
    return `https://${service.tailscaleHostname || service.slug}.${ts.online ? ts.tailnetDomain : project.tailnetDomain}`;
  }
  return `http://${host}:${project.gatewayPort}/${service.slug}/`;
}

function gatewayBundle(project: Project, ts: TailscaleStatus, engine = project.gatewayEngine) {
  const generate = engine === 'nginx' ? generateNginxGateway : generateNitroGateway;
  return generate(project, store.listServices(project.id), ts);
}

function summarizeProject(project: Project, services: StoredService[]): ProjectSummary {
  const summaries: ProjectServiceSummary[] = services.map((service) => ({
    id: service.id,
    name: service.name,
    slug: service.slug,
    kind: service.kind,
    status: service.status,
    sourceType: service.sourceType,
    sourceRef: service.sourceRef,
    exposureMode: service.exposureMode,
    containerId: service.containerId,
    publicUrl: service.publicUrl,
    internalPort: service.internalPort,
  }));
  const reachable = services.filter((service) => service.publicUrl && service.kind !== 'database' && service.kind !== 'gateway');
  const primary = reachable.find((service) => service.status === 'running' && service.kind === 'app')
    ?? reachable.find((service) => service.status === 'running')
    ?? reachable.find((service) => service.kind === 'app')
    ?? reachable[0];
  return {
    ...project,
    serviceCount: services.length,
    runningCount: services.filter((service) => service.status === 'running').length,
    containerCount: services.reduce((count, service) => count + (service.containerId ? 1 : 0) + (service.sidecarContainerId ? 1 : 0), 0)
      + (project.gatewayContainerId ? 1 : 0),
    primaryUrl: primary?.publicUrl ?? null,
    services: summaries,
  };
}

export function listProjectSummaries(): ProjectSummary[] {
  const byProject = new Map<string, StoredService[]>();
  for (const service of store.listServices()) {
    const list = byProject.get(service.projectId) ?? [];
    list.push(service);
    byProject.set(service.projectId, list);
  }
  return store.listProjects().map((project) => summarizeProject(project, byProject.get(project.id) ?? []));
}

export function getProjectSummary(projectId: string): ProjectSummary {
  const project = getProject(projectId);
  return summarizeProject(project, store.listServices(project.id));
}

export function updateProjectSettings(projectId: string, patch: ProjectSettingsPatch) {
  const { id } = getProject(projectId);
  return withProjectLock(id, async () => {
    const githubUrl = patch.githubUrl === undefined ? undefined
      : patch.githubUrl ? normalizeGitHubUrl(patch.githubUrl) ?? patch.githubUrl : null;
    const updated = store.updateProject(id, {
      name: patch.name,
      description: patch.description,
      environment: patch.environment,
      projectType: patch.projectType,
      githubUrl,
      githubBranch: patch.githubBranch ?? undefined,
    });
    if (!updated) throw new RequestError(`Project not found: ${projectId}`, 404);
    eventBus.publish('project.updated', updated, id);
    return getProjectSummary(id);
  });
}

export function deleteProjectCompletely(projectId: string) {
  const { id } = getProject(projectId);
  return withProjectLock(id, async () => {
    const project = getProject(id);
    const services = store.listServices(id);
    const logs: string[] = [];
    const docker = await getDockerInfo();
    if (docker.available) {
      await removeProjectResources({ project, services, onLog: (line) => logs.push(line) });
    } else if (project.gatewayContainerId || services.some((service) => service.containerId || service.sidecarContainerId)) {
      logs.push('[cleanup] Docker unavailable; containers created for this project may need manual removal.');
    }
    removeProjectFiles(id, services.map((service) => service.id));
    store.deleteProject(id);
    eventBus.publish('project.deleted', { id, name: project.name }, id);
    return {
      ok: true,
      projectId: id,
      removedServices: services.length,
      dockerCleanup: docker.available,
      message: `Deleted ${project.name}${services.length ? ` and ${services.length} service(s)` : ''}`,
      logs,
    };
  });
}

export async function generateGatewayForProject(projectId: string, engine?: GatewayEngine): Promise<GeneratedGatewayBundle> {
  const ts = await getTailscaleStatus();
  return gatewayBundle(getProject(projectId), ts, engine);
}

export async function getProjectCanvas(projectId: string) {
  const ts = await getTailscaleStatus();
  const project = getProject(projectId);
  const services = store.listServices(project.id);
  const generate = project.gatewayEngine === 'nginx' ? generateNginxGateway : generateNitroGateway;
  return { project, services, edges: store.listEdges(project.id), gatewayBundle: generate(project, services, ts) };
}

async function syncGateway(project: Project, deploy: boolean, engine = project.gatewayEngine, saveEngine = true) {
  const bundle = gatewayBundle(project, await getTailscaleStatus(), engine);
  const shouldDeploy = deploy && (await getDockerInfo()).available;
  try {
    const result = await writeAndDeployGateway({ project, bundle, deployContainer: shouldDeploy });
    const log = deploy && !shouldDeploy ? `${result.log}. Docker unavailable; gateway launch skipped.` : result.log;
    const updated = store.updateProject(project.id, {
      gatewayEngine: saveEngine ? engine : project.gatewayEngine,
      gatewayContainerId: result.containerId,
      gatewayStatus: shouldDeploy ? 'running' : project.gatewayStatus,
      appliedGatewayRoutes: shouldDeploy ? bundle.routes : project.appliedGatewayRoutes,
    })!;
    if (updated.gatewayEngine !== project.gatewayEngine) eventBus.publish('project.updated', updated, project.id);
    eventBus.publish('gateway.switched', { project: updated, bundle, log }, project.id);
    return { project: updated, bundle, log };
  } catch (error) {
    let gatewayContainerId = project.gatewayContainerId;
    let gatewayStatus: Project['gatewayStatus'] = 'failed';
    if (project.gatewayContainerId) {
      try {
        const previous = await inspectContainer(project.gatewayContainerId);
        gatewayContainerId = previous?.Id ?? null;
        if (containerStatus(previous) === 'running') gatewayStatus = 'running';
      } catch {
        // Keep the saved ID for a later reconciliation if Docker became unavailable.
      }
    }
    const updated = store.updateProject(project.id, { gatewayContainerId, gatewayStatus })!;
    eventBus.publish('gateway.switched', { project: updated, bundle, error: message(error) }, project.id);
    throw error;
  }
}

async function refreshGateway(project: Project, launch = false) {
  if (project.gatewayContainerId && project.gatewayStatus === 'running' && (await getDockerInfo()).available) {
    const active = await inspectContainer(project.gatewayContainerId);
    const engine = active?.Config.Labels?.['tailrail.engine'];
    if (engine === 'nginx' || engine === 'nitro') return syncGateway(project, true, engine, false);
  }
  return syncGateway(project, launch || project.gatewayStatus === 'running');
}

export function syncProjectGateway(projectId: string, deploy: boolean) {
  const { id } = getProject(projectId);
  return withProjectLock(id, () => syncGateway(getProject(id), deploy));
}

export function switchProjectGatewayEngine(projectId: string, engine: GatewayEngine, deploy = true) {
  const { id } = getProject(projectId);
  return withProjectLock(id, () => syncGateway(getProject(id), deploy, engine));
}

function findParent(config: AgentConfig | null, projectId: string, child?: Service) {
  if (!config) return null;
  const ref = config.deployedByServiceId || config.deployedByAgentName;
  const parent = ref
    ? store.getService(ref, projectId) ?? store.listServices(projectId).find((service) => service.name === ref) ?? null
    : null;
  if (config.deployedByServiceId && parent?.id !== config.deployedByServiceId) throw new RequestError('Deployment parent must belong to this project');
  if (!parent) return null;
  const lineage = store.listEdges(projectId).filter((edge) => edge.relation === 'deployed_by');
  const pending = [parent.id];
  const seen = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (id === child?.id) throw new RequestError('Agent lineage cannot contain cycles');
    if (seen.has(id)) continue;
    seen.add(id);
    pending.push(...lineage.filter((edge) => edge.targetServiceId === id).map((edge) => edge.sourceServiceId));
  }
  return parent;
}

function normalizeAgentConfig(config: AgentConfig | null, parent: Service | null): AgentConfig | null {
  if (!config) return null;
  return {
    ...config,
    deployedByServiceId: parent?.id ?? null,
    deployedByAgentName: parent?.name ?? config.deployedByAgentName ?? null,
  };
}

export function updateServiceSettings(id: string, patch: ServicePatch, mergeEnv = false) {
  const { projectId } = getService(id);
  return withProjectLock(projectId, async () => {
    const existing = getService(id);
    const project = getProject(projectId);
    const ts = await getTailscaleStatus();
    const next = { ...patch };
    if (mergeEnv && patch.env) next.env = { ...existing.env, ...patch.env };
    if (patch.agentConfig !== undefined) {
      const parent = findParent(patch.agentConfig, projectId, existing);
      next.agentConfig = normalizeAgentConfig(patch.agentConfig, parent);
    }
    const service = store.updateService(existing.id, {
      ...next,
      publicUrl: computePublicUrl(project, { ...existing, ...next }, ts),
    })!;
    if (patch.agentConfig !== undefined) {
      store.setDeploymentParent(projectId, service.id, service.agentConfig?.deployedByServiceId ?? null);
    }
    eventBus.publish('service.updated', service, projectId);
    if (existing.exposureMode !== service.exposureMode || existing.name !== service.name) {
      await refreshGateway(project);
    }
    return service;
  });
}

export function deployOrCreateService(input: ServiceInput) {
  const { id } = getProject(input.projectId);
  return withProjectLock(id, () => {
    const existing = store.listServices(id).find((service) => service.name === input.name);
    return deployService(getProject(id), input, existing);
  });
}

async function deployService(project: Project, input: ServiceInput, existing?: StoredService) {
  const projectId = project.id;
  const ts = await getTailscaleStatus();
  const sourceType = input.sourceType ?? (input.inlineFiles ? 'inline' : existing?.sourceType ?? 'image');
  const kind = input.kind ?? existing?.kind ?? 'app';
  const rawSourceRef = input.sourceRef || (sourceType === existing?.sourceType ? existing.sourceRef : undefined)
    || (sourceType === 'inline' ? `inline://${input.name}` : sourceType === 'image' ? 'nginx:alpine' : '');
  // Expand GitHub shorthands (owner/repo, github.com/owner/repo); full clone URLs are kept as given.
  const sourceRef = sourceType === 'git' && !/^(?:https?:\/\/|ssh:\/\/|git@)/.test(rawSourceRef)
    ? normalizeGitHubUrl(rawSourceRef) ?? rawSourceRef : rawSourceRef;
  const gitBranch = sourceType !== 'git' ? null
    : input.gitBranch !== undefined ? input.gitBranch || null : existing?.gitBranch ?? null;
  const defaultPort = kind === 'database' ? 5432 : sourceType === 'image' && /^nginx[:@]/.test(sourceRef) ? 80 : 3000;
  const internalPort = input.internalPort ?? existing?.internalPort ?? defaultPort;
  const inlineFiles = input.inlineFiles === undefined ? existing?.inlineFiles ?? null : input.inlineFiles;
  validateServiceSource(sourceType, sourceRef, inlineFiles);

  const config = input.agentConfig === undefined ? existing?.agentConfig ?? null : input.agentConfig;
  const parent = config && input.agentConfig !== undefined ? findParent(config, projectId, existing) : null;
  const agentConfig = input.agentConfig === undefined ? config : normalizeAgentConfig(config, parent);
  const exposureMode = input.exposureMode ?? existing?.exposureMode ?? 'gateway';
  const gatewayEngine = input.gatewayEngine ?? existing?.gatewayEngine ?? 'inherit';
  const projectEngine = input.selectProjectGateway ?? project.gatewayEngine;
  const effectiveEngine = gatewayEngine === 'inherit' ? projectEngine : gatewayEngine;
  const docker = input.startContainer === false ? null : await getDockerInfo();
  const start = docker?.available ?? false;

  const settings = {
    name: input.name,
    kind,
    sourceType,
    sourceRef,
    gitBranch,
    inlineFiles,
    internalPort,
    gatewayEngine,
    exposureMode,
    env: { ...existing?.env, ...input.env },
    agentConfig,
  };
  let service = existing
    ? store.updateService(existing.id, { ...settings, tailscaleHostname: input.tailscaleHostname,
      status: start ? 'deploying' : existing.status, lastError: start ? null : existing.lastError })!
    : store.createService({ ...settings, projectId, tailscaleHostname: input.tailscaleHostname,
      status: start ? 'deploying' : 'idle' });

  service = store.updateService(service.id, { publicUrl: computePublicUrl(project, service, ts) })!;
  if (input.agentConfig !== undefined) {
    store.setDeploymentParent(projectId, service.id, service.agentConfig?.deployedByServiceId ?? null);
  }
  for (const targetRef of input.connectToServiceIds ?? []) {
    const target = store.getService(targetRef, projectId);
    if (target && target.id !== service.id) store.ensureEdge(projectId, service.id, target.id, 'connects_to');
  }
  eventBus.publish(existing ? 'service.updated' : 'service.created', service, projectId);

  const deployment = store.createDeployment({
    serviceId: service.id,
    status: start ? 'building' : 'queued',
    triggeredBy: input.triggeredBy ?? 'ui',
    gatewayEngine: effectiveEngine,
    commitOrTag: service.sourceType === 'git' ? service.gitBranch || 'git' : service.sourceRef,
    logs: `[tailrail] Deploying ${service.name} via ${effectiveEngine}`,
  });
  eventBus.publish('deployment.updated', deployment, projectId);
  const logs = [deployment.logs];
  const onLog = (line: string) => {
    logs.push(line);
    store.updateDeployment(deployment.id, { logs: logs.join('\n') });
  };

  let serviceStarted = false;
  let failed = false;
  try {
    if (!start) {
      onLog(docker ? '[docker] Daemon unavailable; saved blueprint' : '[tailrail] Saved blueprint');
      await syncGateway(project, false, projectEngine);
    } else {
      const mcpHost = exposureMode === 'tailscale-sidecar' && ts.online
        ? urlHost(ts.selfTailscaleIp) : 'host.docker.internal';
      const resolvedEnv: Record<string, string> = {
        PORT: String(service.internalPort),
        ...service.env,
        TAILRAIL_PROJECT_ID: projectId,
        TAILRAIL_SERVICE_ID: service.id,
        TAILRAIL_SERVICE_NAME: service.name,
        TAILRAIL_GATEWAY_ENGINE: effectiveEngine,
      };
      if (service.kind === 'agent' || service.kind === 'mcp') {
        resolvedEnv.TAILRAIL_AGENT_NAME = service.name;
        const parentId = service.agentConfig?.deployedByServiceId;
        const parent = parentId ? store.getService(parentId, projectId) : null;
        resolvedEnv.TAILRAIL_PARENT_AGENT = parent?.name ?? service.agentConfig?.deployedByAgentName ?? '';
        if (service.agentConfig?.canDeployAgents) {
          resolvedEnv.TAILRAIL_MCP_URL = process.env.TAILRAIL_MCP_URL || `http://${mcpHost}:${SERVER_PORT}/mcp`;
          onLog(`[agent] Injected TAILRAIL_MCP_URL=${resolvedEnv.TAILRAIL_MCP_URL}`);
        }
      }
      const containers = await deployServiceContainer({ project, service, resolvedEnv, onLog });
      service = store.updateService(service.id, { ...containers, runtimePort: containers.sidecarContainerId ? null : service.internalPort, status: 'running', lastError: null })!;
      serviceStarted = true;
      const route = exposureMode === 'gateway' && kind !== 'database' && kind !== 'gateway';
      const result = input.selectProjectGateway
        ? await syncGateway(project, route || project.gatewayStatus === 'running', projectEngine)
        : await refreshGateway(project, route);
      onLog(`[gateway] ${result.log}`);
    }
  } catch (error) {
    failed = true;
    onLog(`[error] ${message(error)}`);
    if (!serviceStarted && start) {
      try {
        const previous = existing?.containerId ? await inspectContainer(existing.containerId) : null;
        const previousSidecar = existing?.sidecarContainerId ? await inspectContainer(existing.sidecarContainerId) : null;
        if (existing && containerStatus(previous) === 'running'
            && (!existing.sidecarContainerId || containerStatus(previousSidecar) === 'running')) {
          service = store.updateService(service.id, { ...existing, lastError: message(error) })!;
          store.setDeploymentParent(projectId, service.id, existing.agentConfig?.deployedByServiceId ?? null);
        } else {
          service = store.updateService(service.id, {
            status: 'failed', runtimePort: null, containerId: previous?.Id ?? null, sidecarContainerId: previousSidecar?.Id ?? null,
            lastError: message(error),
          })!;
          await refreshGateway(project);
        }
      } catch (inspectError) {
        onLog(`[reconcile] ${message(inspectError)}`);
        service = store.updateService(service.id, { status: 'failed', lastError: message(error) })!;
      }
    } else {
      service = store.updateService(service.id, { lastError: message(error) })!;
    }
  }

  const finished = store.updateDeployment(deployment.id, {
    status: failed ? 'failed' : 'success',
    logs: logs.join('\n'),
    finishedAt: new Date().toISOString(),
  })!;
  eventBus.publish('service.updated', service, projectId);
  eventBus.publish('deployment.updated', finished, projectId);
  return { service, deploymentId: finished.id, logs: finished.logs };
}

export function runServiceAction(serviceId: string, action: ServiceAction, triggeredBy = 'ui') {
  const { projectId } = getService(serviceId);
  return withProjectLock(projectId, async () => {
    const service = getService(serviceId);
    const project = getProject(projectId);
    if (action === 'redeploy' || action === 'start' || action === 'restart') {
      const res = await deployService(project, { projectId, name: service.name, triggeredBy }, service);
      const ok = res.service.status === 'running' && !res.service.lastError
        && store.listDeployments(service.id).find((deployment) => deployment.id === res.deploymentId)?.status === 'success';
      return { ok, service: res.service, message: ok ? `Deployed ${service.name}` : res.service.lastError || res.logs };
    }

    if (service.containerId) await removeContainerIfExists(service.containerId);
    if (service.sidecarContainerId) await removeContainerIfExists(service.sidecarContainerId);
    if (action === 'delete') {
      store.deleteService(service.id);
      eventBus.publish('service.deleted', { id: service.id, projectId }, projectId);
      await refreshGateway(project);
      return { ok: true, message: `Deleted ${service.name}` };
    }
    const updated = store.updateService(service.id, {
      status: 'stopped', runtimePort: null, containerId: null, sidecarContainerId: null, lastError: null,
    })!;
    eventBus.publish('service.updated', updated, projectId);
    await refreshGateway(project);
    return { ok: true, service: updated, message: `Stopped ${service.name}` };
  });
}

export async function getCombinedServiceLogs(serviceId: string): Promise<{ containerLogs: string; deploymentLogs: string }> {
  const service = getService(serviceId);
  const [latestDeploy] = store.listDeployments(service.id);
  return {
    containerLogs: service.containerId ? await getContainerLogs(service.containerId, 200) : '(No container)',
    deploymentLogs: latestDeploy?.logs || '(No deployments yet)',
  };
}

export async function reconcileOnStartup(ts: TailscaleStatus) {
  const docker = await getDockerInfo();
  for (const { id } of store.listProjects()) {
    await withProjectLock(id, async () => {
      let project = getProject(id);
      store.failInterruptedDeployments(id);
      for (const service of store.listServices(id)) {
        const publicUrl = computePublicUrl(project, service, ts);
        if (!docker.available) {
          if (!service.containerId && service.status === 'deploying') {
            store.updateService(service.id, { publicUrl, status: 'failed', lastError: 'Deployment interrupted' });
          }
          continue;
        }
        const tracked = service.containerId ? await inspectContainer(service.containerId) : null;
        const trackedSidecar = service.sidecarContainerId ? await inspectContainer(service.sidecarContainerId) : null;
        const managed = !tracked && service.status === 'deploying'
          ? await findManagedContainers(`tailrail.service=${service.id}`) : [];
        const app = tracked ?? managed.find((container) => container.Config.Labels?.['tailrail.role'] !== 'sidecar') ?? null;
        const sidecar = trackedSidecar ?? managed.find((container) => container.Config.Labels?.['tailrail.role'] === 'sidecar') ?? null;
        const needsSidecar = !!service.sidecarContainerId || service.exposureMode === 'tailscale-sidecar';
        const status = app ? containerStatus(app)
          : service.containerId || service.status === 'running' ? 'stopped'
          : service.status === 'deploying' ? 'failed' : service.status;
        const sidecarFailed = needsSidecar && status === 'running' && containerStatus(sidecar) !== 'running';
        const runtimePort = app && status === 'running' && !needsSidecar
          ? await reconcileServiceNetwork(service, app) : null;
        store.updateService(service.id, {
          runtimePort,
          containerId: app?.Id ?? null,
          sidecarContainerId: sidecar?.Id ?? null,
          status: sidecarFailed ? 'failed' : status,
          lastError: sidecarFailed ? 'Tailscale sidecar is unavailable'
            : status === 'failed' ? service.lastError || 'Container failed or deployment was interrupted'
            : status === 'running' ? null : service.lastError,
          publicUrl,
        });
      }

      if (docker.available) {
        const previous = project.gatewayContainerId ? await inspectContainer(project.gatewayContainerId) : null;
        const gateways = (await findManagedContainers(`tailrail.project=${id}`))
          .filter((container) => container.Config.Labels?.['tailrail.engine']);
        const gateway = containerStatus(previous) === 'running' ? previous
          : gateways.find((container) => containerStatus(container) === 'running') ?? previous;
        project = store.updateProject(id, {
          gatewayContainerId: gateway?.Id ?? null,
          gatewayStatus: gateway || project.gatewayContainerId || project.gatewayStatus === 'running'
            ? containerStatus(gateway) : project.gatewayStatus,
        })!;
        for (const stale of gateways) {
          if (stale.Id !== gateway?.Id) await removeContainerIfExists(stale.Id);
        }
      }
      if (docker.available && project.gatewayStatus === 'running') await refreshGateway(project);
    }).catch((error) => console.error(`[tailrail] Could not reconcile project ${id}: ${message(error)}`));
  }
}
