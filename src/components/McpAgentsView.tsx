import React, { useState } from 'react';
import {
  Activity,
  Bot,
  Check,
  Copy,
  GitBranch,
  Play,
  Plug,
  Sparkles,
  Terminal,
} from 'lucide-react';
import { api } from '../api';
import type { GatewayEngine, McpAuditEntry, Project, Service, SystemStatus } from '../../shared/types';

interface McpAgentsViewProps {
  project: Project;
  services: Service[];
  audit: McpAuditEntry[];
  status: SystemStatus | null;
  onRefresh: () => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

export function McpAgentsView({
  project,
  services,
  audit,
  status,
  onRefresh,
  onToast,
}: McpAgentsViewProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Interactive Agent-Deploys-Agent Playground
  const agents = services.filter((s) => s.kind === 'agent' || s.kind === 'mcp');
  const [parentAgent, setParentAgent] = useState(agents[0]?.name || 'orchestrator-agent');
  const [childName, setChildName] = useState('coder-subagent');
  const [childRole, setChildRole] = useState('Writes & deploys vibe-coded microservices');
  const [engineChoice, setEngineChoice] = useState<GatewayEngine>(project.gatewayEngine);
  const [canDeployAgents, setCanDeployAgents] = useState(true);
  const [startContainer, setStartContainer] = useState(true);
  const [running, setRunning] = useState(false);
  const [lastOutput, setLastOutput] = useState<string | null>(null);

  const mcpUrl = status?.mcpTailscaleUrl || status?.mcpHttpUrl || 'http://127.0.0.1:4242/mcp';
  const workspaceRoot = status?.workspaceRoot || process.cwd?.() || '.';

  const httpMcpSnippet = JSON.stringify(
    {
      mcpServers: {
        tailrail: {
          type: 'http',
          url: mcpUrl,
        },
      },
    },
    null,
    2,
  );

  const stdioMcpSnippet = JSON.stringify(
    {
      mcpServers: {
        tailrail: {
          command: 'npx',
          args: ['tsx', `${workspaceRoot}/server/mcp-stdio.ts`],
        },
      },
    },
    null,
    2,
  );

  const copy = (key: string, text: string) => {
    navigator.clipboard.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const handleTestDeployAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    setRunning(true);
    setLastOutput(null);
    try {
      const res = await api.invokeMcpTool(
        'deploy_agent',
        {
          projectId: project.id,
          name: childName.trim(),
          role: childRole.trim(),
          deployedBy: parentAgent,
          canDeployAgents,
          gatewayEngine: engineChoice,
          startContainer,
        },
        parentAgent,
      );
      setLastOutput(JSON.stringify(res, null, 2));
      onToast(res.summary, 'ok');
      onRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLastOutput(`Error: ${msg}`);
      onToast(msg, 'err');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="mx-auto max-w-6xl space-y-6">
        <div>
          <h1 className="text-xl font-semibold text-white">MCP Server &amp; Agent-to-Agent Orchestration</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Connect any coding agent (Claude Code, Codex, Cursor, T3 Code, or your own Dockerized agents) to TailRail&apos;s
            MCP server so agents can deploy apps, switch between <span className="text-violet-300">Nitro</span> and{' '}
            <span className="text-emerald-300">Nginx</span>, and spawn child agents onto your tailnet.
          </p>
        </div>

        {/* Connection Snippets */}
        <div className="grid gap-4 md:grid-cols-2">
          <div className="rounded-2xl border border-[#2a2838] bg-[#14131c] p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Plug className="h-4 w-4 text-violet-400" />
                Streamable HTTP MCP (Tailnet &amp; Docker Agents)
              </div>
              <button
                type="button"
                onClick={() => copy('http', httpMcpSnippet)}
                className="inline-flex items-center gap-1 rounded-md border border-[#2d2b3d] px-2 py-1 text-[11px] text-zinc-300 hover:bg-[#1e1d2a]"
              >
                {copiedKey === 'http' ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                Copy
              </button>
            </div>
            <div className="mt-1.5 font-mono text-[11px] text-violet-300">{mcpUrl}</div>
            <pre className="mt-2.5 overflow-auto rounded-lg bg-[#0b0a0f] p-3 font-mono text-[11px] text-zinc-300">
              {httpMcpSnippet}
            </pre>
          </div>

          <div className="rounded-2xl border border-[#2a2838] bg-[#14131c] p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Terminal className="h-4 w-4 text-emerald-400" />
                Stdio MCP (Local CLI / IDE Agents)
              </div>
              <button
                type="button"
                onClick={() => copy('stdio', stdioMcpSnippet)}
                className="inline-flex items-center gap-1 rounded-md border border-[#2d2b3d] px-2 py-1 text-[11px] text-zinc-300 hover:bg-[#1e1d2a]"
              >
                {copiedKey === 'stdio' ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                Copy
              </button>
            </div>
            <div className="mt-1.5 font-mono text-[11px] text-zinc-400">npm run mcp:stdio</div>
            <pre className="mt-2.5 overflow-auto rounded-lg bg-[#0b0a0f] p-3 font-mono text-[11px] text-zinc-300">
              {stdioMcpSnippet}
            </pre>
          </div>
        </div>

        {/* Live MCP Playground: Agent Deploying Agent */}
        <div className="grid gap-5 lg:grid-cols-5">
          <form
            onSubmit={handleTestDeployAgent}
            className="space-y-3.5 rounded-2xl border border-violet-500/35 bg-[#151420] p-5 lg:col-span-3"
          >
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-violet-400" />
              <h2 className="text-sm font-semibold text-white">
                Test MCP Tool: <code className="text-violet-300">deploy_agent</code>
              </h2>
            </div>
            <p className="text-xs text-zinc-400">
              Simulates an agent calling TailRail MCP to deploy a child agent onto your tailnet and draw the lineage edge on the Railway canvas.
            </p>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="text-xs text-zinc-400">Parent Agent (caller)</label>
                <input
                  value={parentAgent}
                  onChange={(e) => setParentAgent(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#2d2b3d] bg-[#0e0d14] px-3 py-1.5 font-mono text-xs text-white focus:border-violet-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="text-xs text-zinc-400">New Child Agent Name</label>
                <input
                  required
                  value={childName}
                  onChange={(e) => setChildName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#2d2b3d] bg-[#0e0d14] px-3 py-1.5 font-mono text-xs text-white focus:border-violet-500 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="text-xs text-zinc-400">Child Agent Role</label>
              <input
                value={childRole}
                onChange={(e) => setChildRole(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#2d2b3d] bg-[#0e0d14] px-3 py-1.5 text-xs text-white focus:border-violet-500 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-1">
              <div className="flex items-center gap-2 text-xs">
                <span className="text-zinc-400">Gateway:</span>
                <button
                  type="button"
                  onClick={() => setEngineChoice('nitro')}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                    engineChoice === 'nitro' ? 'bg-violet-600 text-white' : 'bg-[#1f1d2c] text-zinc-400'
                  }`}
                >
                  Nitro
                </button>
                <button
                  type="button"
                  onClick={() => setEngineChoice('nginx')}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                    engineChoice === 'nginx' ? 'bg-emerald-600 text-white' : 'bg-[#1f1d2c] text-zinc-400'
                  }`}
                >
                  Nginx
                </button>
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
                <input
                  type="checkbox"
                  checked={canDeployAgents}
                  onChange={(e) => setCanDeployAgents(e.target.checked)}
                  className="accent-violet-500"
                />
                Inject TAILRAIL_MCP_URL (recursive)
              </label>

              <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
                <input
                  type="checkbox"
                  checked={startContainer}
                  onChange={(e) => setStartContainer(e.target.checked)}
                  className="accent-violet-500"
                />
                Launch live Docker container
              </label>
            </div>

            <button
              type="submit"
              disabled={running}
              className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              {running ? 'Running MCP tool...' : 'Invoke deploy_agent via MCP'}
            </button>

            {lastOutput && (
              <pre className="max-h-44 overflow-auto rounded-lg bg-[#0b0a0f] p-3 font-mono text-[11px] text-zinc-300">
                {lastOutput}
              </pre>
            )}
          </form>

          {/* Registered Agent Lineage */}
          <div className="rounded-2xl border border-[#2a2838] bg-[#14131c] p-5 lg:col-span-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Bot className="h-4 w-4 text-violet-400" />
              Agent Registry ({agents.length})
            </div>
            <div className="mt-3 space-y-2.5">
              {agents.map((a) => (
                <div key={a.id} className="rounded-xl border border-[#262433] bg-[#100f16] p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-white">{a.name}</span>
                    <span className="rounded-full bg-[#1e1d2b] px-2 py-0.5 text-[10px] capitalize text-zinc-300">
                      {a.status}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-zinc-400">{a.agentConfig?.role || 'Agent service'}</div>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-[10px]">
                    {a.agentConfig?.deployedByAgentName && (
                      <span className="inline-flex items-center gap-1 rounded bg-[#1d1b29] px-1.5 py-0.5 text-zinc-300">
                        <GitBranch className="h-2.5 w-2.5 text-violet-400" />
                        parent: {a.agentConfig.deployedByAgentName}
                      </span>
                    )}
                    {a.agentConfig?.canDeployAgents && (
                      <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-violet-300">
                        recursive MCP deployer
                      </span>
                    )}
                  </div>
                </div>
              ))}
              {agents.length === 0 && (
                <div className="text-xs text-zinc-500">No agents registered in this project yet.</div>
              )}
            </div>
          </div>
        </div>

        {/* Live MCP Audit Feed */}
        <div className="overflow-hidden rounded-2xl border border-[#2a2838] bg-[#14131c]">
          <div className="flex items-center justify-between border-b border-[#242230] px-4 py-3">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
              <Activity className="h-3.5 w-3.5 text-violet-400" />
              Live MCP Tool Audit Feed ({audit.length})
            </div>
            <span className="text-[11px] text-zinc-500">
              12 MCP tools available: deploy_agent, deploy_service, switch_gateway_engine, get_agent_topology...
            </span>
          </div>
          <div className="divide-y divide-[#22202d]">
            {audit.map((entry) => (
              <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      entry.status === 'ok' ? 'bg-emerald-400' : 'bg-rose-500'
                    }`}
                  />
                  <span className="rounded bg-[#222030] px-1.5 py-0.5 font-mono text-[11px] text-violet-300">
                    {entry.toolName}
                  </span>
                  <span className="font-mono text-[11px] text-zinc-400">{entry.agentName}</span>
                  <span className="truncate text-zinc-300">{entry.resultSummary}</span>
                </div>
                <div className="shrink-0 font-mono text-[10px] text-zinc-500">
                  {entry.durationMs}ms • {new Date(entry.createdAt).toLocaleTimeString()}
                </div>
              </div>
            ))}
            {audit.length === 0 && (
              <div className="px-4 py-6 text-center text-xs text-zinc-500">
                No MCP tool calls yet. Use the playground above or connect Claude Code / Codex to <code>{mcpUrl}</code>.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
