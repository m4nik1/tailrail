import type {
  CanvasEdge,
  Deployment,
  GatewayEngine,
  GeneratedGatewayBundle,
  McpAuditEntry,
  Project,
  Service,
  SystemStatus,
} from '../shared/types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getStatus: () => request<SystemStatus>('/api/status'),
  listProjects: () => request<{ projects: Project[] }>('/api/projects'),
  createProject: (body: {
    name: string;
    description?: string;
    environment?: 'production' | 'staging';
    gatewayEngine?: GatewayEngine;
  }) => request<{ project: Project }>('/api/projects', { method: 'POST', body: JSON.stringify(body) }),

  getCanvas: (projectId: string) =>
    request<{
      project: Project;
      services: Service[];
      edges: CanvasEdge[];
      gatewayBundle: GeneratedGatewayBundle;
    }>(`/api/projects/${projectId}/canvas`),

  switchGateway: (projectId: string, engine: GatewayEngine, deployContainer = true) =>
    request<{ project: Project; bundle: GeneratedGatewayBundle; log: string }>(
      `/api/projects/${projectId}/gateway/switch`,
      { method: 'POST', body: JSON.stringify({ engine, deployContainer }) },
    ),

  deployGateway: (projectId: string) =>
    request<{ project: Project; bundle: GeneratedGatewayBundle; log: string }>(
      `/api/projects/${projectId}/gateway/deploy`,
      { method: 'POST' },
    ),

  previewGateway: (projectId: string, engine?: GatewayEngine) =>
    request<GeneratedGatewayBundle>(
      `/api/projects/${projectId}/gateway/preview${engine ? `?engine=${engine}` : ''}`,
    ),

  createService: (projectId: string, body: Record<string, unknown>) =>
    request<{ service: Service; deploymentId: string; logs: string }>(
      `/api/projects/${projectId}/services`,
      { method: 'POST', body: JSON.stringify(body) },
    ),

  updateService: (serviceId: string, patch: Record<string, unknown>) =>
    request<{ service: Service }>(`/api/services/${serviceId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  serviceAction: (serviceId: string, action: 'start' | 'stop' | 'restart' | 'redeploy' | 'delete') =>
    request<{ ok: boolean; service?: Service; message: string }>(`/api/services/${serviceId}/action`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),

  getServiceDetails: (serviceId: string) =>
    request<{
      service: Service;
      deployments: Deployment[];
      logs: { containerLogs: string; deploymentLogs: string };
      sidecarFiles: { composeYaml: string; serveJson: string };
    }>(`/api/services/${serviceId}/details`),

  getMcpAudit: () => request<{ entries: McpAuditEntry[] }>('/api/mcp/audit'),

  invokeMcpTool: (toolName: string, args: Record<string, unknown>, callerAgent?: string) =>
    request<{ ok: boolean; summary: string; data: unknown }>('/api/mcp/invoke', {
      method: 'POST',
      body: JSON.stringify({ toolName, args, callerAgent }),
    }),
};
