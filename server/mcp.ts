import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { store } from './db.js';
import { getDockerInfo } from './docker.js';
import { urlHost } from './engines/routes.js';
import { eventBus } from './events.js';
import {
  deployOrCreateService,
  generateGatewayForProject,
  getCombinedServiceLogs,
  runServiceAction,
  SERVER_PORT,
  switchProjectGatewayEngine,
  updateServiceSettings,
} from './orchestrator.js';
import { getTailscaleStatus } from './tailscale.js';
import { action, agentConfig, engine, env, name, projectInput, RequestError, serviceInput } from './validation.js';

interface McpToolResult {
  summary: string;
  data: Record<string, unknown>;
}

const caller = z.object({ callerAgent: name.optional() });
const projectSelector = caller.extend({ projectId: name.optional() });
const serviceSelector = caller.extend({ serviceId: name });

function resolveProject(ref?: string) {
  if (ref) {
    const project = store.getProject(ref);
    if (!project) throw new RequestError(`Project not found: ${ref}`, 404);
    return project;
  }
  const [project] = store.listProjects();
  if (!project) throw new RequestError('No projects exist yet. Call create_project first.', 404);
  return project;
}

function tool<Shape extends z.ZodRawShape>(
  description: string,
  schema: z.ZodObject<Shape>,
  run: (args: z.output<z.ZodObject<Shape>>, caller: string) => Promise<McpToolResult>,
) {
  return { description, schema, execute: (args: unknown, caller: string) => run(schema.strict().parse(args), caller) };
}

const deployInput = serviceInput.merge(projectSelector);

function checkDeployment(result: Awaited<ReturnType<typeof deployOrCreateService>>) {
  if (result.service.lastError) throw new RequestError(result.service.lastError, 409);
}

const tools = {
  tailrail_status: tool('Get Docker, Tailscale, project and MCP endpoint status.', caller, async () => {
    const [docker, ts] = await Promise.all([getDockerInfo(), getTailscaleStatus()]);
    const projects = store.listProjects();
    return {
      summary: `Tailnet ${ts.online ? 'online' : 'offline'}, ${projects.length} project(s)`,
      data: {
        docker,
        tailscale: ts,
        mcpHttpUrl: `http://${ts.online ? urlHost(ts.selfTailscaleIp) : '127.0.0.1'}:${SERVER_PORT}/mcp`,
        projects: projects.map((project) => ({ ...project, serviceCount: store.listServices(project.id).length })),
      },
    };
  }),

  list_projects: tool('List TailRail projects and their gateway engines.', caller, async () => {
    const projects = store.listProjects();
    return { summary: `Found ${projects.length} project(s)`, data: { projects } };
  }),

  create_project: tool('Create a TailRail project with a Nitro or Nginx gateway.', projectInput.merge(caller), async (args) => {
    const ts = await getTailscaleStatus();
    const project = store.createProject({ ...args, tailnetDomain: ts.tailnetDomain });
    eventBus.publish('project.updated', project, project.id);
    return { summary: `Created "${project.name}" with a ${project.gatewayEngine} gateway`, data: { project } };
  }),

  list_services: tool('List services in a project, or in all projects when projectId is omitted.', projectSelector, async (args) => {
    const services = store.listServices(args.projectId ? resolveProject(args.projectId).id : undefined);
    return { summary: `Listed ${services.length} service(s)`, data: { services } };
  }),

  deploy_service: tool('Deploy a service. Set startContainer to false to save a blueprint.', deployInput, async ({ projectId, ...args }, caller) => {
    const project = resolveProject(projectId);
    const result = await deployOrCreateService({ ...args, projectId: project.id, triggeredBy: `mcp:${caller}` });
    checkDeployment(result);
    return { summary: `Deployed "${result.service.name}" (${result.service.status})`, data: result };
  }),

  deploy_agent: tool(
    'Deploy a child agent and record its parent in the project. Agents with canDeployAgents receive the TailRail MCP URL.',
    deployInput.omit({ kind: true }).extend({
      role: agentConfig.shape.role,
      deployedBy: name.optional(),
      canDeployAgents: z.boolean().optional(),
      model: agentConfig.shape.model,
      mcpEndpointPath: agentConfig.shape.mcpEndpointPath,
      mcpServers: agentConfig.shape.mcpServers,
    }),
    async ({ projectId, deployedBy, role, model, mcpEndpointPath, mcpServers, ...args }, caller) => {
      const project = resolveProject(projectId);
      const parent = deployedBy ?? caller;
      const canDeployAgents = args.canDeployAgents ?? true;
      const internalPort = args.internalPort ?? 3000;
      const sourceType = args.sourceType ?? (args.inlineFiles || !args.sourceRef ? 'inline' : 'image');
      const inlineFiles = sourceType === 'inline' && !args.inlineFiles
        ? scaffoldAgent(args.name, role, canDeployAgents, internalPort) : args.inlineFiles;
      const result = await deployOrCreateService({
        ...args,
        projectId: project.id,
        kind: 'agent',
        sourceType,
        inlineFiles,
        internalPort,
        selectProjectGateway: args.gatewayEngine === 'inherit' ? undefined : args.gatewayEngine,
        agentConfig: {
          role,
          model,
          mcpEndpointPath: mcpEndpointPath ?? '/mcp',
          canDeployAgents,
          deployedByAgentName: parent,
          mcpServers: mcpServers ?? (canDeployAgents ? ['tailrail-mcp'] : []),
        },
        triggeredBy: `mcp:${caller}`,
      });
      checkDeployment(result);
      return { summary: `"${parent}" deployed "${result.service.name}" (${result.service.status})`, data: result };
    },
  ),

  switch_gateway_engine: tool(
    'Select a project gateway engine and optionally launch it.',
    projectSelector.extend({ engine, deployContainer: z.boolean().optional() }),
    async (args) => {
      const project = resolveProject(args.projectId);
      const result = await switchProjectGatewayEngine(project.id, args.engine, args.deployContainer);
      return { summary: `Selected ${args.engine} for "${project.name}" (${result.bundle.routes.length} routes)`, data: result };
    },
  ),

  get_gateway_config: tool(
    'Preview the generated Nitro or Nginx configuration.',
    projectSelector.extend({ engine: engine.optional() }),
    async (args) => {
      const bundle = await generateGatewayForProject(resolveProject(args.projectId).id, args.engine);
      return { summary: `Generated ${bundle.engine} gateway configuration`, data: { ...bundle } };
    },
  ),

  set_env_vars: tool(
    'Merge environment variables into a service and optionally redeploy.',
    serviceSelector.extend({ env, redeploy: z.boolean().optional() }),
    async (args, caller) => {
      const service = await updateServiceSettings(args.serviceId, { env: args.env }, true);
      if (args.redeploy) {
        const result = await runServiceAction(service.id, 'redeploy', `mcp:${caller}`);
        if (!result.ok) throw new RequestError(result.message, 409);
        return { summary: result.message, data: result };
      }
      return { summary: `Updated environment variables on "${service.name}"`, data: { service } };
    },
  ),

  service_action: tool('Start, stop, restart, redeploy or delete a service.', serviceSelector.extend({ action }), async (args, caller) => {
    const result = await runServiceAction(args.serviceId, args.action, `mcp:${caller}`);
    if (!result.ok) throw new RequestError(result.message, 409);
    return { summary: result.message, data: result };
  }),

  get_service_logs: tool('Read container and deployment logs for a service.', serviceSelector, async (args) => ({
    summary: `Fetched logs for ${args.serviceId}`,
    data: await getCombinedServiceLogs(args.serviceId),
  })),

  get_agent_topology: tool('List agent nodes and their project relationships.', projectSelector, async (args) => {
    const project = resolveProject(args.projectId);
    const services = store.listServices(project.id);
    const edges = store.listEdges(project.id);
    const agents = services.filter((service) => service.kind === 'agent' || service.kind === 'mcp');
    return {
      summary: `${agents.length} agent/MCP node(s), ${services.length} service(s), ${edges.length} edge(s)`,
      data: {
        project,
        agents: agents.map((agent) => ({
          id: agent.id,
          name: agent.name,
          kind: agent.kind,
          status: agent.status,
          publicUrl: agent.publicUrl,
          exposureMode: agent.exposureMode,
          role: agent.agentConfig?.role,
          canDeployAgents: agent.agentConfig?.canDeployAgents ?? false,
          deployedBy: agent.agentConfig?.deployedByAgentName ?? null,
        })),
        edges,
      },
    };
  }),
};

function scaffoldAgent(name: string, role: string, canDeployAgents: boolean, port: number): Record<string, string> {
  const metadata = JSON.stringify({ agent: name, role, canDeployAgents });
  return {
    'server.mjs': `import http from 'node:http';

const port = Number(process.env.PORT || ${port});
const metadata = ${metadata};
http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(req.url === '/health' ? { ok: true, agent: metadata.agent } : {
    ...metadata,
    deployedBy: process.env.TAILRAIL_PARENT_AGENT || null,
    tailrailMcpUrl: process.env.TAILRAIL_MCP_URL || null,
    gatewayEngine: process.env.TAILRAIL_GATEWAY_ENGINE || null,
  }));
}).listen(port, '0.0.0.0');
`,
    Dockerfile: `FROM node:22-alpine
WORKDIR /app
COPY server.mjs .
EXPOSE ${port}
CMD ["node", "server.mjs"]
`,
  };
}

export async function executeTailRailTool(toolName: string, args: Record<string, unknown>, callerAgent = 'external-agent') {
  const started = Date.now();
  const parsedCaller = name.safeParse(args.callerAgent);
  const caller = parsedCaller.success ? parsedCaller.data : callerAgent;
  // Keep source and environment secrets out of the audit log and its SSE event.
  const auditArgs = { ...args };
  for (const key of ['env', 'inlineFiles', 'sourceRef']) {
    if (key in auditArgs) auditArgs[key] = '[redacted]';
  }
  const audit = (status: 'ok' | 'error', resultSummary: string) => {
    const entry = store.logMcpCall({
      agentName: caller, toolName, args: auditArgs, resultSummary, status, durationMs: Date.now() - started,
    });
    eventBus.publish('mcp.call', entry);
  };
  let result: McpToolResult;
  try {
    if (!Object.hasOwn(tools, toolName)) throw new RequestError(`Unknown MCP tool: ${toolName}`, 404);
    result = await tools[toolName as keyof typeof tools].execute(args, caller);
  } catch (error) {
    const summary = error instanceof z.ZodError
      ? error.issues.map((issue) => `${issue.path.join('.') || 'arguments'}: ${issue.message}`).join('; ')
      : error instanceof Error ? error.message : String(error);
    audit('error', summary);
    if (error instanceof z.ZodError) throw new RequestError(summary);
    throw error;
  }
  audit('ok', result.summary);
  return result;
}

export function createTailRailMcpServer() {
  const server = new McpServer({ name: 'tailrail-mcp', version: '0.1.0' });
  const invoke = async (name: string, args: Record<string, unknown>): Promise<CallToolResult> => {
    try {
      const { summary, data } = await executeTailRailTool(name, args);
      return { content: [{ type: 'text', text: JSON.stringify({ summary, ...data }, null, 2) }] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }] };
    }
  };
  for (const [name, definition] of Object.entries(tools)) {
    server.registerTool(name, { description: definition.description, inputSchema: definition.schema }, (args: Record<string, unknown>) => invoke(name, args));
  }
  // Audit unknown tools and rejected arguments through the same path as REST invocations.
  server.server.setRequestHandler(CallToolRequestSchema, ({ params }) => invoke(params.name, params.arguments ?? {}));
  return server;
}
