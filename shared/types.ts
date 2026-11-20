export type GatewayEngine = 'nitro' | 'nginx';
export type ServiceGatewayOverride = 'inherit' | GatewayEngine;
export type ExposureMode = 'gateway' | 'tailscale-sidecar';
export type ServiceKind = 'app' | 'agent' | 'mcp' | 'database' | 'gateway';
export type ServiceStatus = 'running' | 'deploying' | 'stopped' | 'failed' | 'idle';
export type SourceType = 'image' | 'local' | 'git' | 'inline';
export type EdgeRelation = 'routes_to' | 'deployed_by' | 'connects_to' | 'mcp_client';

export interface Project {
  id: string;
  name: string;
  slug: string;
  description: string;
  environment: 'production' | 'staging';
  gatewayEngine: GatewayEngine;
  gatewayPort: number;
  gatewayContainerId: string | null;
  gatewayStatus: ServiceStatus;
  tailnetDomain: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentConfig {
  role: string;
  model?: string;
  mcpEndpointPath?: string;
  canDeployAgents: boolean;
  deployedByServiceId?: string | null;
  deployedByAgentName?: string | null;
  mcpServers?: string[];
  systemPromptSummary?: string;
}

export interface Service {
  id: string;
  projectId: string;
  name: string;
  slug: string;
  kind: ServiceKind;
  status: ServiceStatus;
  sourceType: SourceType;
  sourceRef: string;
  inlineFiles: Record<string, string> | null;
  internalPort: number;
  hostPort: number | null;
  gatewayEngine: ServiceGatewayOverride;
  exposureMode: ExposureMode;
  tailscaleHostname: string;
  publicUrl: string;
  env: Record<string, string>;
  agentConfig: AgentConfig | null;
  containerId: string | null;
  sidecarContainerId: string | null;
  posX: number;
  posY: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Deployment {
  id: string;
  serviceId: string;
  status: 'queued' | 'building' | 'deploying' | 'success' | 'failed';
  triggeredBy: string;
  gatewayEngine: GatewayEngine;
  commitOrTag: string;
  logs: string;
  startedAt: string;
  finishedAt: string | null;
}

export interface CanvasEdge {
  id: string;
  projectId: string;
  sourceServiceId: string;
  targetServiceId: string;
  relation: EdgeRelation;
}

export interface McpAuditEntry {
  id: string;
  agentName: string;
  toolName: string;
  args: Record<string, unknown>;
  resultSummary: string;
  status: 'ok' | 'error';
  durationMs: number;
  createdAt: string;
}

export interface TailscaleStatus {
  available: boolean;
  online: boolean;
  backendState: string;
  selfHostname: string;
  selfTailscaleIp: string;
  tailnetDomain: string;
  magicDnsSuffix: string;
  peerCount: number;
}

export interface SystemStatus {
  dockerAvailable: boolean;
  dockerVersion: string | null;
  tailscale: TailscaleStatus;
  serverPort: number;
  mcpHttpUrl: string;
  mcpTailscaleUrl: string | null;
  workspaceRoot: string;
}

export interface GeneratedGatewayBundle {
  engine: GatewayEngine;
  projectId: string;
  gatewayPort: number;
  entryFile: string;
  files: Record<string, string>;
  routes: Array<{
    serviceId: string;
    serviceName: string;
    slug: string;
    kind: ServiceKind;
    upstream: string;
    publicUrl: string;
    exposureMode: ExposureMode;
  }>;
}
