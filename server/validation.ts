import { z } from 'zod';

const text = z.string().max(4096);
export const name = z.string().trim().min(1).max(128).regex(/^[^\x00-\x1f\x7f]+$/);
export const engine = z.enum(['nitro', 'nginx']);
export const port = z.number().int().min(1).max(65535);
export const action = z.enum(['start', 'stop', 'restart', 'redeploy', 'delete']);
export const env = z.record(z.string().regex(/^(?!__proto__$)[A-Za-z_][A-Za-z0-9_]*$/), z.string().regex(/^[^\0]*$/));
export const inlineFiles = z.record(
  z.string().max(512).refine((file) => file.split('/').every(
    (part) => part !== '.' && part !== '..' && /^[\w.-]+$/.test(part),
  ), 'Expected a relative file path without traversal'),
  z.string(),
);

export const projectInput = z.object({
  name,
  description: text.optional(),
  environment: z.enum(['production', 'staging']).optional(),
  gatewayEngine: engine.optional(),
});

const networkInput = z.object({
  internalPort: port.optional(),
  gatewayEngine: z.enum(['inherit', 'nitro', 'nginx']).optional(),
  exposureMode: z.enum(['gateway', 'tailscale-sidecar']).optional(),
  tailscaleHostname: z.string().trim().toLowerCase().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/).optional(),
  env: env.optional(),
});

export const serviceInput = networkInput.extend({
  name,
  kind: z.enum(['app', 'agent', 'mcp', 'database', 'gateway']).optional(),
  sourceType: z.enum(['image', 'local', 'git', 'inline']).optional(),
  sourceRef: text.regex(/^[^\x00-\x1f\x7f]*$/).optional(),
  inlineFiles: inlineFiles.nullish(),
  startContainer: z.boolean().optional(),
  connectToServiceIds: z.array(name).max(100).optional(),
});

export const agentConfig = z.object({
  role: text,
  model: text.optional(),
  mcpEndpointPath: z.string().max(1024).startsWith('/').optional(),
  canDeployAgents: z.boolean(),
  deployedByServiceId: name.nullish(),
  deployedByAgentName: name.nullish(),
  mcpServers: z.array(name).max(100).optional(),
  systemPromptSummary: text.optional(),
});

export const servicePatch = networkInput.extend({
  name: name.optional(),
  posX: z.number().finite().optional(),
  posY: z.number().finite().optional(),
  agentConfig: agentConfig.nullable().optional(),
}).strict();

export class RequestError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export function validateServiceSource(
  sourceType: 'image' | 'local' | 'git' | 'inline',
  sourceRef: string,
  files: Record<string, string> | null,
) {
  if (sourceType === 'image' && !/^[A-Za-z0-9][A-Za-z0-9_.:/@-]*$/.test(sourceRef)) {
    throw new RequestError('Expected a Docker image reference');
  }
  if (sourceType === 'git' && !/^(?:https?:\/\/|ssh:\/\/|git@[^:\s]+:)[^\s]+$/.test(sourceRef)) {
    throw new RequestError('Expected an HTTP(S) or SSH Git URL');
  }
  if (sourceType === 'local' && !sourceRef.trim()) throw new RequestError('Expected a local directory');
  if (sourceType === 'inline' && (!files || !Object.keys(inlineFiles.parse(files)).length)) {
    throw new RequestError('Expected at least one inline file');
  }
}
