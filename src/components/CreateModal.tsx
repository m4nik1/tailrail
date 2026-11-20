import React, { useState } from 'react';
import { Bot, Cpu, Database, Globe, Shield, X } from 'lucide-react';
import type { ExposureMode, Project, ServiceKind, SourceType } from '../../shared/types';

interface CreateModalProps {
  project: Project;
  defaultParentAgent?: string | null;
  onClose: () => void;
  onSubmit: (payload: Record<string, unknown>) => Promise<void>;
}

const DEFAULT_INLINE_CODE = `import http from 'node:http';
const port = Number(process.env.PORT || 3000);
http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({
    service: process.env.TAILRAIL_SERVICE_NAME || 'vibe-app',
    engine: process.env.TAILRAIL_GATEWAY_ENGINE || 'nitro',
    mcpUrl: process.env.TAILRAIL_MCP_URL || null,
    ok: true,
    time: new Date().toISOString()
  }, null, 2));
}).listen(port, '0.0.0.0', () => console.log('Listening on :' + port));
`;

export function CreateModal({ project, defaultParentAgent, onClose, onSubmit }: CreateModalProps) {
  const [kind, setKind] = useState<ServiceKind>(defaultParentAgent ? 'agent' : 'app');
  const [name, setName] = useState(defaultParentAgent ? 'worker-agent' : 'my-vibe-app');
  const [sourceType, setSourceType] = useState<SourceType>('inline');
  const [sourceRef, setSourceRef] = useState('nginx:alpine');
  const [inlineCode, setInlineCode] = useState(DEFAULT_INLINE_CODE);
  const [internalPort, setInternalPort] = useState(3000);
  const [exposureMode, setExposureMode] = useState<ExposureMode>('gateway');
  const [role, setRole] = useState('Autonomous agent service on tailnet');
  const [canDeployAgents, setCanDeployAgents] = useState(true);
  const [deployedBy, setDeployedBy] = useState(defaultParentAgent || 'human');
  const [startContainer, setStartContainer] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const selectTemplate = (nextKind: ServiceKind) => {
    setKind(nextKind);
    if (nextKind === 'database') {
      setName('postgres-db');
      setSourceType('image');
      setSourceRef('postgres:16-alpine');
      setInternalPort(5432);
    } else if (nextKind === 'agent') {
      setName('vibe-agent');
      setSourceType('inline');
      setInternalPort(3000);
    } else if (nextKind === 'mcp') {
      setName('tools-mcp');
      setSourceType('inline');
      setInternalPort(3000);
    } else {
      setName('my-vibe-app');
      setSourceType('inline');
      setInternalPort(3000);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        name: name.trim(),
        kind,
        sourceType,
        sourceRef: sourceType === 'inline' ? `inline://${name.trim()}` : sourceRef.trim(),
        inlineFiles:
          sourceType === 'inline'
            ? {
                'server.mjs': inlineCode,
                Dockerfile: `FROM node:22-alpine\nWORKDIR /app\nCOPY server.mjs .\nEXPOSE ${internalPort}\nCMD ["node", "server.mjs"]\n`,
              }
            : null,
        internalPort: Number(internalPort) || 3000,
        exposureMode,
        startContainer,
        env:
          kind === 'database'
            ? { POSTGRES_USER: 'tailrail', POSTGRES_PASSWORD: 'tailrail-password', POSTGRES_DB: 'app' }
            : {},
        agentConfig:
          kind === 'agent' || kind === 'mcp'
            ? {
                role,
                canDeployAgents,
                deployedByAgentName: deployedBy || 'human',
                mcpEndpointPath: '/mcp',
              }
            : null,
      };
      await onSubmit(payload);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-[#2d2b3e] bg-[#14131d] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#242230] px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-white">Deploy to {project.name}</h2>
            <p className="text-xs text-zinc-400">
              Routed via <span className="uppercase text-violet-300">{project.gatewayEngine}</span> or Tailscale Sidecar
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-[#1f1e2c] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="max-h-[78vh] space-y-4 overflow-y-auto p-5">
          {/* Kind Selector */}
          <div className="grid grid-cols-4 gap-2">
            {(
              [
                { k: 'app', label: 'Vibe App', icon: <Globe className="h-4 w-4 text-emerald-400" /> },
                { k: 'agent', label: 'AI Agent', icon: <Bot className="h-4 w-4 text-violet-400" /> },
                { k: 'mcp', label: 'MCP Server', icon: <Cpu className="h-4 w-4 text-fuchsia-400" /> },
                { k: 'database', label: 'Postgres DB', icon: <Database className="h-4 w-4 text-sky-400" /> },
              ] as const
            ).map((item) => (
              <button
                key={item.k}
                type="button"
                onClick={() => selectTemplate(item.k)}
                className={`flex flex-col items-center gap-1.5 rounded-xl border p-3 text-xs font-medium transition ${
                  kind === item.k
                    ? 'border-violet-500 bg-violet-500/15 text-white'
                    : 'border-[#282636] bg-[#100f16] text-zinc-400 hover:border-zinc-600'
                }`}
              >
                {item.icon}
                {item.label}
              </button>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="text-xs text-zinc-400">Service Name</label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#2a2838] bg-[#0e0d14] px-3 py-2 font-mono text-xs text-white focus:border-violet-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="text-xs text-zinc-400">Internal Port</label>
              <input
                type="number"
                value={internalPort}
                onChange={(e) => setInternalPort(Number(e.target.value))}
                className="mt-1 w-full rounded-lg border border-[#2a2838] bg-[#0e0d14] px-3 py-2 font-mono text-xs text-white focus:border-violet-500 focus:outline-none"
              />
            </div>
          </div>

          {/* Source Type */}
          <div>
            <label className="text-xs text-zinc-400">Deployment Source</label>
            <div className="mt-1 grid grid-cols-4 gap-1.5 rounded-lg border border-[#262433] bg-[#0e0d14] p-1">
              {(['inline', 'image', 'local', 'git'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setSourceType(st)}
                  className={`rounded-md py-1.5 text-xs font-medium capitalize ${
                    sourceType === st ? 'bg-[#262438] text-white' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {st === 'inline' ? 'Inline Code' : st === 'local' ? 'Local Dir' : st === 'git' ? 'Git Repo' : 'Docker Image'}
                </button>
              ))}
            </div>
          </div>

          {sourceType === 'inline' ? (
            <div>
              <label className="text-xs text-zinc-400">Inline Node.js Server (auto-built with Docker)</label>
              <textarea
                rows={6}
                value={inlineCode}
                onChange={(e) => setInlineCode(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#2a2838] bg-[#0b0a0f] p-3 font-mono text-[11px] text-zinc-200 focus:border-violet-500 focus:outline-none"
              />
            </div>
          ) : (
            <div>
              <label className="text-xs text-zinc-400">
                {sourceType === 'image'
                  ? 'Docker Image (e.g. nginx:alpine, postgres:16-alpine)'
                  : sourceType === 'git'
                    ? 'Git Repository URL'
                    : 'Absolute Local Directory Path'}
              </label>
              <input
                required
                value={sourceRef}
                onChange={(e) => setSourceRef(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#2a2838] bg-[#0e0d14] px-3 py-2 font-mono text-xs text-white focus:border-violet-500 focus:outline-none"
              />
            </div>
          )}

          {/* Exposure Choice */}
          {kind !== 'database' && (
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setExposureMode('gateway')}
                className={`rounded-xl border p-3 text-left ${
                  exposureMode === 'gateway'
                    ? 'border-violet-500 bg-violet-500/10'
                    : 'border-[#282636] bg-[#100f16]'
                }`}
              >
                <div className="text-xs font-semibold text-white">
                  {project.gatewayEngine.toUpperCase()} Gateway
                </div>
                <div className="mt-0.5 text-[11px] text-zinc-400">
                  Shared tailnet proxy on :{project.gatewayPort}/{name || 'app'}/
                </div>
              </button>
              <button
                type="button"
                onClick={() => setExposureMode('tailscale-sidecar')}
                className={`rounded-xl border p-3 text-left ${
                  exposureMode === 'tailscale-sidecar'
                    ? 'border-sky-500 bg-sky-500/10'
                    : 'border-[#282636] bg-[#100f16]'
                }`}
              >
                <div className="flex items-center gap-1 text-xs font-semibold text-white">
                  <Shield className="h-3.5 w-3.5 text-sky-400" />
                  Tailscale Sidecar
                </div>
                <div className="mt-0.5 text-[11px] text-zinc-400">
                  Dedicated https://{name || 'app'}.{project.tailnetDomain}
                </div>
              </button>
            </div>
          )}

          {/* Agent Fields */}
          {(kind === 'agent' || kind === 'mcp') && (
            <div className="space-y-2.5 rounded-xl border border-violet-500/30 bg-violet-500/5 p-3.5">
              <div className="grid gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="text-xs text-zinc-400">Agent Role</label>
                  <input
                    value={role}
                    onChange={(e) => setRole(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#2a2838] bg-[#0e0d14] px-2.5 py-1.5 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="text-xs text-zinc-400">Deployed By (parent agent)</label>
                  <input
                    value={deployedBy}
                    onChange={(e) => setDeployedBy(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#2a2838] bg-[#0e0d14] px-2.5 py-1.5 font-mono text-xs text-white"
                  />
                </div>
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
                <input
                  type="checkbox"
                  checked={canDeployAgents}
                  onChange={(e) => setCanDeployAgents(e.target.checked)}
                  className="accent-violet-500"
                />
                Grant TailRail MCP access so this agent can deploy sub-agents
              </label>
            </div>
          )}

          <div className="flex items-center justify-between border-t border-[#242230] pt-4">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
              <input
                type="checkbox"
                checked={startContainer}
                onChange={(e) => setStartContainer(e.target.checked)}
                className="accent-violet-500"
              />
              Build &amp; start Docker container immediately
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-[#2a2838] px-3.5 py-2 text-xs text-zinc-300 hover:bg-[#1c1b26]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
              >
                {submitting ? 'Deploying...' : startContainer ? 'Deploy Now' : 'Save Blueprint'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
