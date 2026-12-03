import fs from 'node:fs';
import path from 'node:path';
import { networkInterfaces } from 'node:os';
import express, { type ErrorRequestHandler } from 'express';
import { z } from 'zod';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { seedDefaultProjectIfEmpty, store, WORKSPACE_ROOT } from './db.js';
import { getDockerInfo } from './docker.js';
import { urlHost } from './engines/routes.js';
import { eventBus } from './events.js';
import { inspectGitHubRepo } from './github.js';
import { createTailRailMcpServer, executeTailRailTool } from './mcp.js';
import {
  deleteProjectCompletely,
  deployOrCreateService,
  generateGatewayForProject,
  getProjectSummary,
  getCombinedServiceLogs,
  getProjectCanvas,
  listProjectSummaries,
  reconcileOnStartup,
  runServiceAction,
  SERVER_PORT,
  switchProjectGatewayEngine,
  syncProjectGateway,
  updateProjectSettings,
  updateServiceSettings,
} from './orchestrator.js';
import { buildTailscaleSidecarCompose, getTailscaleStatus } from './tailscale.js';
import {
  action,
  agentConfig,
  engine,
  githubInspectInput,
  name,
  projectInput,
  projectPatch,
  RequestError,
  serviceInput,
  servicePatch,
} from './validation.js';
import type { SystemStatus } from '../shared/types.js';

const initialTs = await getTailscaleStatus();
seedDefaultProjectIfEmpty(initialTs.tailnetDomain, initialTs.selfTailscaleIp);
await reconcileOnStartup(initialTs);

const app = express();
app.disable('x-powered-by');
const extraHosts = (process.env.TAILRAIL_ALLOWED_HOSTS ?? '').toLowerCase().split(',').map((host) => host.trim()).filter(Boolean);
const extraAddresses = (process.env.TAILRAIL_ALLOWED_ADDRESSES ?? '').split(',').map((address) => address.trim()).filter(Boolean);
const allowedHosts = new Set(['localhost', '127.0.0.1', '::1', 'host.docker.internal', ...extraHosts]);
app.use(['/api', '/mcp'], async (req, res, next) => {
  const address = req.socket.localAddress?.replace(/^::ffff:/, '');
  const hostname = req.hostname?.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const local = address === '127.0.0.1' || address === '::1';
  const ts = !local || !allowedHosts.has(hostname) ? await getTailscaleStatus() : null;
  const interfaceAddresses = !local ? networkInterfaces() : {};
  const tailnet = ts?.online && (address === ts.selfTailscaleIp
    || interfaceAddresses.tailscale0?.some((entry) => entry.address === address));
  const dockerHost = !local && (hostname === 'host.docker.internal')
    && Object.entries(interfaceAddresses).some(([device, entries]) =>
      (device === 'docker0' || device.startsWith('br-')) && entries?.some((entry) => entry.address === address));
  if (!local && !tailnet && !dockerHost && (!address || !extraAddresses.includes(address))) {
    return res.status(403).json({ error: 'Management API requires a local, Docker, or tailnet address' });
  }
  const tailnetHosts = ts?.online
    ? [ts.selfTailscaleIp, ts.selfHostname, `${ts.selfHostname}.${ts.tailnetDomain}`, ...(interfaceAddresses.tailscale0 ?? []).map((entry) => entry.address)]
    : [];
  if (!allowedHosts.has(hostname) && !tailnetHosts.some((host) => host.toLowerCase() === hostname)) {
    return res.status(403).json({ error: 'Unrecognized request host' });
  }
  const origin = req.get('origin');
  if (origin) {
    let originHost: string | undefined;
    try { originHost = new URL(origin).host.toLowerCase(); } catch { /* Invalid origin. */ }
    if (!originHost || originHost !== req.get('host')?.toLowerCase() || req.get('sec-fetch-site') === 'cross-site') {
      return res.status(403).json({ error: 'Cross-origin request rejected' });
    }
  }
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '5mb' }));

app.get('/api/events', (_req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const send = (frame: string) => {
    if (!res.write(frame)) res.destroy();
  };
  const unsubscribe = eventBus.subscribe((event) => send(`data: ${JSON.stringify(event)}\n\n`));
  send(`data: ${JSON.stringify({ type: 'connected', timestamp: new Date().toISOString() })}\n\n`);
  const heartbeat = setInterval(() => send(': heartbeat\n\n'), 20_000);
  res.once('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

app.post('/mcp', async (req, res) => {
  const server = createTailRailMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.once('close', () => {
    void server.close().catch((error) => console.error('[mcp] Transport cleanup failed:', error));
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});

app.all('/mcp', (_req, res) => {
  res.setHeader('Allow', 'POST');
  res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Use POST for stateless MCP' }, id: null });
});

app.get('/api/status', async (_req, res) => {
  const [docker, ts] = await Promise.all([getDockerInfo(), getTailscaleStatus(true)]);
  const status: SystemStatus = {
    dockerAvailable: docker.available,
    dockerVersion: docker.version,
    tailscale: ts,
    serverPort: SERVER_PORT,
    mcpHttpUrl: `http://127.0.0.1:${SERVER_PORT}/mcp`,
    mcpTailscaleUrl: ts.online ? `http://${urlHost(ts.selfTailscaleIp)}:${SERVER_PORT}/mcp` : null,
    workspaceRoot: WORKSPACE_ROOT,
  };
  res.json(status);
});

app.get('/api/projects', (_req, res) => {
  res.json({ projects: listProjectSummaries() });
});

app.post('/api/projects', async (req, res) => {
  const input = projectInput.strict().parse(req.body);
  const ts = await getTailscaleStatus();
  const project = store.createProject({
    name: input.name,
    description: input.description,
    environment: input.environment,
    gatewayEngine: input.gatewayEngine,
    projectType: input.projectType,
    githubUrl: input.githubUrl,
    githubBranch: input.githubBranch,
    tailnetDomain: ts.tailnetDomain,
  });
  eventBus.publish('project.updated', project, project.id);
  res.status(201).json({ project: getProjectSummary(project.id) });
});

app.patch('/api/projects/:projectId', async (req, res) => {
  const project = await updateProjectSettings(req.params.projectId, projectPatch.parse(req.body));
  res.json({ project });
});

app.delete('/api/projects/:projectId', async (req, res) => {
  res.json(await deleteProjectCompletely(req.params.projectId));
});

app.post('/api/github/inspect', async (req, res) => {
  const { url, branch } = githubInspectInput.parse(req.body);
  res.json(await inspectGitHubRepo(url, branch));
});

app.get('/api/projects/:projectId/canvas', async (req, res) => {
  res.json(await getProjectCanvas(req.params.projectId));
});

const switchInput = z.object({ engine, deployContainer: z.boolean().optional() }).strict();
app.post('/api/projects/:projectId/gateway/switch', async (req, res) => {
  const { engine, deployContainer } = switchInput.parse(req.body);
  res.json(await switchProjectGatewayEngine(req.params.projectId, engine, deployContainer));
});

app.post('/api/projects/:projectId/gateway/deploy', async (req, res) => {
  res.json(await syncProjectGateway(req.params.projectId, true));
});

app.get('/api/projects/:projectId/gateway/preview', async (req, res) => {
  res.json(await generateGatewayForProject(req.params.projectId, engine.optional().parse(req.query.engine)));
});

const createService = serviceInput.extend({ agentConfig: agentConfig.nullable().optional(), triggeredBy: name.optional() }).strict();
app.post('/api/projects/:projectId/services', async (req, res) => {
  const body = createService.parse(req.body);
  res.status(201).json(await deployOrCreateService({ ...body, projectId: req.params.projectId }));
});

app.patch('/api/services/:serviceId', async (req, res) => {
  const service = await updateServiceSettings(req.params.serviceId, servicePatch.parse(req.body));
  res.json({ service });
});

app.post('/api/services/:serviceId/action', async (req, res) => {
  const { action: command } = z.object({ action }).strict().parse(req.body);
  res.json(await runServiceAction(req.params.serviceId, command));
});

app.get('/api/services/:serviceId/details', async (req, res) => {
  const service = store.getService(req.params.serviceId);
  if (!service) throw new RequestError('Service not found', 404);
  const deployments = store.listDeployments(service.id);
  const logs = await getCombinedServiceLogs(service.id);
  const sidecarFiles = buildTailscaleSidecarCompose({
    serviceId: service.id,
    tailscaleHostname: service.tailscaleHostname,
    imageOrBuild: service.sourceType === 'image' ? { image: service.sourceRef } : { buildContext: '.' },
    internalPort: service.internalPort,
    env: { PORT: String(service.internalPort), ...service.env },
  });
  res.json({ service, deployments, logs, sidecarFiles });
});

app.get('/api/mcp/audit', (_req, res) => res.json({ entries: store.listMcpAudit(60) }));

const invokeInput = z.object({
  toolName: name,
  args: z.record(z.unknown()).default({}),
  callerAgent: name.default('ui-playground'),
}).strict();
app.post('/api/mcp/invoke', async (req, res) => {
  const { toolName, args, callerAgent } = invokeInput.parse(req.body);
  res.json({ ok: true, ...await executeTailRailTool(toolName, args, callerAgent) });
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found' }));

const staticDir = path.join(WORKSPACE_ROOT, 'dist-web');
if (fs.existsSync(path.join(staticDir, 'index.html'))) {
  app.use(express.static(staticDir));
  app.get('/{*splat}', (_req, res) => res.sendFile(path.join(staticDir, 'index.html')));
}

const handleError: ErrorRequestHandler = (error: unknown, req, res, next) => {
  if (res.headersSent) return next(error);
  const status = error instanceof RequestError ? error.status : error instanceof z.ZodError ? 400
    : error instanceof Error && 'status' in error && (error.status === 400 || error.status === 413) ? error.status : 500;
  const detail = error instanceof z.ZodError
    ? error.issues.map((issue) => `${issue.path.join('.') || 'request'}: ${issue.message}`).join(', ')
    : error instanceof Error ? error.message : 'Unexpected server error';
  if (status >= 500) console.error('[tailrail]', error);
  if (req.path === '/mcp') {
    res.status(status).json({ jsonrpc: '2.0', error: { code: status === 400 ? -32700 : -32603, message: detail }, id: null });
  } else if (req.path === '/api/mcp/invoke') {
    res.status(status).json({ ok: false, error: detail });
  } else {
    res.status(status).json({ error: detail });
  }
};
app.use(handleError);

const server = app.listen(SERVER_PORT, process.env.TAILRAIL_BIND_HOST || '::', () => {
  console.log(`[TailRail] http://127.0.0.1:${SERVER_PORT}`);
  if (initialTs.online) console.log(`[TailRail] Tailnet MCP: http://${urlHost(initialTs.selfTailscaleIp)}:${SERVER_PORT}/mcp`);
});
server.on('error', (error) => {
  console.error('[TailRail] Could not start HTTP server:', error.message);
  process.exitCode = 1;
});
