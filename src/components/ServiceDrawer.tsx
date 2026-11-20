import React, { useEffect, useState } from 'react';
import {
  Bot,
  Check,
  Copy,
  Eye,
  EyeOff,
  GitBranch,
  KeyRound,
  Layers,
  Network,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Shield,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { Deployment, ExposureMode, Project, Service } from '../../shared/types';

interface ServiceDrawerProps {
  project: Project;
  service: Service;
  onClose: () => void;
  onRefresh: () => void;
  onSpawnChildAgent: (parentAgentName: string) => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

type TabKey = 'deployments' | 'logs' | 'variables' | 'networking' | 'agent';

export function ServiceDrawer({
  project,
  service,
  onClose,
  onRefresh,
  onSpawnChildAgent,
  onToast,
}: ServiceDrawerProps) {
  const [tab, setTab] = useState<TabKey>('deployments');
  const [deployments, setDeployments] = useState<Deployment[]>([]);
  const [logs, setLogs] = useState<{ containerLogs: string; deploymentLogs: string }>({
    containerLogs: '',
    deploymentLogs: '',
  });
  const [logMode, setLogMode] = useState<'container' | 'build'>('container');
  const [sidecarFiles, setSidecarFiles] = useState<{ composeYaml: string; serveJson: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Env vars state
  const [envPairs, setEnvPairs] = useState<Array<{ key: string; value: string }>>([]);
  const [showSecrets, setShowSecrets] = useState(false);

  // Networking state
  const [exposureMode, setExposureMode] = useState<ExposureMode>(service.exposureMode);
  const [tsHostname, setTsHostname] = useState(service.tailscaleHostname || service.slug);
  const [internalPort, setInternalPort] = useState(service.internalPort);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Agent state
  const [agentRole, setAgentRole] = useState(service.agentConfig?.role || '');
  const [canDeployAgents, setCanDeployAgents] = useState(service.agentConfig?.canDeployAgents ?? false);

  const loadDetails = async () => {
    try {
      const res = await api.getServiceDetails(service.id);
      setDeployments(res.deployments);
      setLogs(res.logs);
      setSidecarFiles(res.sidecarFiles);
    } catch {
      // ignore transient errors
    }
  };

  useEffect(() => {
    setEnvPairs(Object.entries(service.env || {}).map(([key, value]) => ({ key, value })));
    setExposureMode(service.exposureMode);
    setTsHostname(service.tailscaleHostname || service.slug);
    setInternalPort(service.internalPort);
    setAgentRole(service.agentConfig?.role || '');
    setCanDeployAgents(service.agentConfig?.canDeployAgents ?? false);
    loadDetails();
  }, [service.id, service.updatedAt]);

  const handleAction = async (action: 'start' | 'stop' | 'restart' | 'redeploy' | 'delete') => {
    setBusy(action);
    try {
      const res = await api.serviceAction(service.id, action);
      onToast(res.message, res.ok ? 'ok' : 'err');
      if (action === 'delete') {
        onClose();
      } else {
        await loadDetails();
      }
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setBusy(null);
    }
  };

  const handleSaveVars = async (redeploy: boolean) => {
    setBusy('vars');
    try {
      const envObj: Record<string, string> = {};
      for (const p of envPairs) {
        if (p.key.trim()) envObj[p.key.trim()] = p.value;
      }
      await api.updateService(service.id, { env: envObj });
      if (redeploy) {
        await api.serviceAction(service.id, 'redeploy');
        onToast('Saved variables and redeployed service');
      } else {
        onToast('Saved environment variables');
      }
      onRefresh();
      await loadDetails();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setBusy(null);
    }
  };

  const handleSaveNetworking = async () => {
    setBusy('net');
    try {
      await api.updateService(service.id, {
        exposureMode,
        tailscaleHostname: tsHostname.trim() || service.slug,
        internalPort: Number(internalPort) || 3000,
      });
      onToast('Updated networking settings');
      onRefresh();
      await loadDetails();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setBusy(null);
    }
  };

  const handleSaveAgent = async () => {
    setBusy('agent');
    try {
      await api.updateService(service.id, {
        agentConfig: {
          ...(service.agentConfig || { role: agentRole, canDeployAgents }),
          role: agentRole,
          canDeployAgents,
        },
      });
      onToast('Updated agent MCP permissions');
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setBusy(null);
    }
  };

  const copyText = (key: string, text: string) => {
    navigator.clipboard.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const tabs: Array<{ key: TabKey; label: string; icon: React.ReactNode }> = [
    { key: 'deployments', label: 'Deployments', icon: <Layers className="h-3.5 w-3.5" /> },
    { key: 'logs', label: 'Logs', icon: <Terminal className="h-3.5 w-3.5" /> },
    { key: 'variables', label: 'Variables', icon: <KeyRound className="h-3.5 w-3.5" /> },
    { key: 'networking', label: 'Networking', icon: <Network className="h-3.5 w-3.5" /> },
    { key: 'agent', label: 'Agent / MCP', icon: <Bot className="h-3.5 w-3.5" /> },
  ];

  return (
    <div className="fixed inset-y-0 right-0 z-40 flex w-full max-w-[540px] flex-col border-l border-[#2a2838] bg-[#13121b] shadow-2xl">
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-[#242230] px-5 py-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-base font-semibold text-white">{service.name}</h2>
            <span className="rounded-md border border-[#2f2d40] bg-[#1b1a26] px-2 py-0.5 text-[11px] font-medium capitalize text-zinc-300">
              {service.kind}
            </span>
          </div>
          <div className="mt-1 flex items-center gap-2 font-mono text-xs text-zinc-400">
            <span className="truncate">{service.publicUrl || service.sourceRef}</span>
            {service.publicUrl && (
              <button
                type="button"
                onClick={() => copyText('url', service.publicUrl)}
                className="shrink-0 text-zinc-500 hover:text-zinc-200"
              >
                {copiedKey === 'url' ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              </button>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-zinc-400 hover:bg-[#1f1e2c] hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Action Bar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#242230] bg-[#100f16] px-5 py-2.5">
        <button
          type="button"
          disabled={!!busy}
          onClick={() => handleAction('redeploy')}
          className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50"
        >
          <Play className="h-3.5 w-3.5" />
          {busy === 'redeploy' ? 'Deploying...' : service.status === 'running' ? 'Redeploy' : 'Deploy'}
        </button>
        <button
          type="button"
          disabled={!!busy || service.status !== 'running'}
          onClick={() => handleAction('restart')}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#2d2b3d] bg-[#191823] px-2.5 py-1.5 text-xs text-zinc-200 hover:border-zinc-500 disabled:opacity-40"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Restart
        </button>
        <button
          type="button"
          disabled={!!busy || service.status !== 'running'}
          onClick={() => handleAction('stop')}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#2d2b3d] bg-[#191823] px-2.5 py-1.5 text-xs text-zinc-200 hover:border-zinc-500 disabled:opacity-40"
        >
          <Square className="h-3.5 w-3.5" />
          Stop
        </button>
        <div className="flex-1" />
        <button
          type="button"
          disabled={!!busy}
          onClick={() => handleAction('delete')}
          className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-300 hover:bg-rose-500/20 disabled:opacity-40"
        >
          <Trash2 className="h-3.5 w-3.5" />
          Remove
        </button>
      </div>

      {/* Railway Tabs */}
      <div className="flex items-center gap-1 border-b border-[#242230] px-4 pt-2">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition ${
              tab === t.key
                ? 'border-violet-500 text-white'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-5">
        {service.lastError && (
          <div className="mb-4 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
            <div className="font-semibold text-rose-300">Last deployment error</div>
            <div className="mt-1 font-mono">{service.lastError}</div>
          </div>
        )}

        {tab === 'deployments' && (
          <div className="space-y-3">
            <div className="rounded-lg border border-[#262433] bg-[#171620] p-3.5 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="text-zinc-500">Source</div>
                  <div className="mt-0.5 truncate font-mono text-zinc-200">{service.sourceRef || service.sourceType}</div>
                </div>
                <div>
                  <div className="text-zinc-500">Gateway Engine</div>
                  <div className="mt-0.5 font-medium uppercase text-violet-300">
                    {service.exposureMode === 'tailscale-sidecar' ? 'Tailscale Sidecar' : project.gatewayEngine}
                  </div>
                </div>
                <div>
                  <div className="text-zinc-500">Container ID</div>
                  <div className="mt-0.5 font-mono text-zinc-200">{service.containerId || 'not started'}</div>
                </div>
                <div>
                  <div className="text-zinc-500">Port Mapping</div>
                  <div className="mt-0.5 font-mono text-zinc-200">
                    {service.hostPort ?? '—'} → {service.internalPort}
                  </div>
                </div>
              </div>
            </div>

            <div className="text-xs font-medium uppercase tracking-wider text-zinc-500">History</div>
            {deployments.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[#2a2838] p-6 text-center text-xs text-zinc-400">
                No deployments yet. Click <span className="text-violet-300">Deploy</span> above to build &amp; launch this container.
              </div>
            ) : (
              deployments.map((dep) => (
                <div key={dep.id} className="rounded-lg border border-[#262433] bg-[#16151f] p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`h-2 w-2 rounded-full ${
                          dep.status === 'success'
                            ? 'bg-emerald-400'
                            : dep.status === 'failed'
                              ? 'bg-rose-500'
                              : 'bg-amber-400 animate-pulse'
                        }`}
                      />
                      <span className="text-xs font-semibold capitalize text-white">{dep.status}</span>
                      <span className="rounded bg-[#222030] px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                        {dep.gatewayEngine}
                      </span>
                    </div>
                    <span className="text-[11px] text-zinc-500">
                      via <span className="text-zinc-300">{dep.triggeredBy}</span>
                    </span>
                  </div>
                  <pre className="mt-2.5 max-h-40 overflow-auto rounded-md bg-[#0e0d12] p-2.5 font-mono text-[11px] leading-relaxed text-zinc-300">
                    {dep.logs || '(no logs)'}
                  </pre>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'logs' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="inline-flex rounded-lg border border-[#2a2838] bg-[#0f0e14] p-0.5">
                <button
                  type="button"
                  onClick={() => setLogMode('container')}
                  className={`rounded-md px-3 py-1 text-xs font-medium ${
                    logMode === 'container' ? 'bg-[#252336] text-white' : 'text-zinc-400'
                  }`}
                >
                  Runtime Logs
                </button>
                <button
                  type="button"
                  onClick={() => setLogMode('build')}
                  className={`rounded-md px-3 py-1 text-xs font-medium ${
                    logMode === 'build' ? 'bg-[#252336] text-white' : 'text-zinc-400'
                  }`}
                >
                  Build Logs
                </button>
              </div>
              <button
                type="button"
                onClick={loadDetails}
                className="inline-flex items-center gap-1 rounded-md border border-[#2a2838] px-2.5 py-1 text-xs text-zinc-300 hover:bg-[#1d1c28]"
              >
                <RefreshCw className="h-3 w-3" />
                Refresh
              </button>
            </div>
            <pre className="min-h-[340px] overflow-auto rounded-xl border border-[#252332] bg-[#0b0a0f] p-4 font-mono text-xs leading-relaxed text-zinc-300">
              {logMode === 'container' ? logs.containerLogs : logs.deploymentLogs}
            </pre>
          </div>
        )}

        {tab === 'variables' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-xs text-zinc-400">
                Injected into Docker container at runtime. Agents with MCP Deploy enabled also receive{' '}
                <code className="text-violet-300">TAILRAIL_MCP_URL</code> automatically.
              </div>
              <button
                type="button"
                onClick={() => setShowSecrets((s) => !s)}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#2a2838] px-2 py-1 text-xs text-zinc-300 hover:bg-[#1c1b26]"
              >
                {showSecrets ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                {showSecrets ? 'Hide' : 'Reveal'}
              </button>
            </div>

            <div className="space-y-2">
              {envPairs.map((pair, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <input
                    value={pair.key}
                    onChange={(e) =>
                      setEnvPairs((prev) => prev.map((p, i) => (i === idx ? { ...p, key: e.target.value } : p)))
                    }
                    placeholder="KEY"
                    className="w-40 rounded-lg border border-[#2a2838] bg-[#0f0e15] px-2.5 py-1.5 font-mono text-xs text-white focus:border-violet-500 focus:outline-none"
                  />
                  <input
                    type={showSecrets ? 'text' : 'password'}
                    value={pair.value}
                    onChange={(e) =>
                      setEnvPairs((prev) => prev.map((p, i) => (i === idx ? { ...p, value: e.target.value } : p)))
                    }
                    placeholder="value"
                    className="flex-1 rounded-lg border border-[#2a2838] bg-[#0f0e15] px-2.5 py-1.5 font-mono text-xs text-zinc-200 focus:border-violet-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setEnvPairs((prev) => prev.filter((_, i) => i !== idx))}
                    className="rounded-md p-1.5 text-zinc-500 hover:bg-rose-500/15 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setEnvPairs((prev) => [...prev, { key: '', value: '' }])}
              className="inline-flex items-center gap-1 rounded-lg border border-dashed border-[#343147] px-3 py-1.5 text-xs text-zinc-300 hover:border-violet-500/60 hover:text-white"
            >
              <Plus className="h-3.5 w-3.5" />
              New Variable
            </button>

            <div className="flex items-center gap-2 pt-3">
              <button
                type="button"
                disabled={busy === 'vars'}
                onClick={() => handleSaveVars(false)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#2d2b3d] bg-[#1a1924] px-3 py-1.5 text-xs font-medium text-white hover:border-violet-500/50"
              >
                <Save className="h-3.5 w-3.5" />
                Save
              </button>
              <button
                type="button"
                disabled={busy === 'vars'}
                onClick={() => handleSaveVars(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500"
              >
                <Play className="h-3.5 w-3.5" />
                Save &amp; Redeploy
              </button>
            </div>
          </div>
        )}

        {tab === 'networking' && (
          <div className="space-y-4">
            <div className="space-y-2">
              <label className="text-xs font-medium text-zinc-300">Tailscale Exposure Mode</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setExposureMode('gateway')}
                  className={`rounded-xl border p-3 text-left transition ${
                    exposureMode === 'gateway'
                      ? 'border-violet-500 bg-violet-500/10'
                      : 'border-[#2a2838] bg-[#16151f] hover:border-zinc-600'
                  }`}
                >
                  <div className="text-xs font-semibold text-white">
                    Shared Gateway ({project.gatewayEngine.toUpperCase()})
                  </div>
                  <div className="mt-1 text-[11px] text-zinc-400">
                    Routed through project {project.gatewayEngine} proxy on :{project.gatewayPort}/{service.slug}/
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setExposureMode('tailscale-sidecar')}
                  className={`rounded-xl border p-3 text-left transition ${
                    exposureMode === 'tailscale-sidecar'
                      ? 'border-sky-500 bg-sky-500/10'
                      : 'border-[#2a2838] bg-[#16151f] hover:border-zinc-600'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                    <Shield className="h-3.5 w-3.5 text-sky-400" />
                    Tailscale Sidecar
                  </div>
                  <div className="mt-1 text-[11px] text-zinc-400">
                    Own MagicDNS HTTPS URL: https://{tsHostname}.{project.tailnetDomain}
                  </div>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-zinc-400">Tailscale Sidecar Hostname</label>
                <input
                  value={tsHostname}
                  onChange={(e) => setTsHostname(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#2a2838] bg-[#0f0e15] px-3 py-1.5 font-mono text-xs text-white focus:border-violet-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="text-xs text-zinc-400">Container Internal Port</label>
                <input
                  type="number"
                  value={internalPort}
                  onChange={(e) => setInternalPort(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-[#2a2838] bg-[#0f0e15] px-3 py-1.5 font-mono text-xs text-white focus:border-violet-500 focus:outline-none"
                />
              </div>
            </div>

            <button
              type="button"
              disabled={busy === 'net'}
              onClick={handleSaveNetworking}
              className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-violet-500"
            >
              <Save className="h-3.5 w-3.5" />
              Save Networking
            </button>

            {sidecarFiles && (
              <div className="space-y-2 pt-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-zinc-300">
                    Generated Sidecar <code className="text-sky-300">docker-compose.yml</code>
                  </span>
                  <button
                    type="button"
                    onClick={() => copyText('compose', sidecarFiles.composeYaml)}
                    className="inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-white"
                  >
                    {copiedKey === 'compose' ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                    Copy
                  </button>
                </div>
                <pre className="max-h-56 overflow-auto rounded-lg border border-[#252332] bg-[#0b0a0f] p-3 font-mono text-[11px] text-zinc-300">
                  {sidecarFiles.composeYaml}
                </pre>
              </div>
            )}
          </div>
        )}

        {tab === 'agent' && (
          <div className="space-y-4">
            <div className="rounded-xl border border-violet-500/30 bg-violet-500/10 p-3.5 text-xs text-violet-200">
              <div className="flex items-center gap-1.5 font-semibold text-white">
                <Sparkles className="h-4 w-4 text-violet-300" />
                Agent-Deploying-Agent Capabilities
              </div>
              <p className="mt-1 leading-relaxed text-violet-200/80">
                When enabled, TailRail automatically injects <code className="text-white">TAILRAIL_MCP_URL</code> and{' '}
                <code className="text-white">TAILRAIL_AGENT_NAME</code> into this container so it can call{' '}
                <code>deploy_agent</code> or <code>switch_gateway_engine</code> over MCP.
              </p>
            </div>

            {service.agentConfig?.deployedByAgentName && (
              <div className="flex items-center gap-2 rounded-lg border border-[#2a2838] bg-[#16151f] px-3 py-2 text-xs text-zinc-300">
                <GitBranch className="h-3.5 w-3.5 text-violet-400" />
                Deployed by parent agent:{' '}
                <span className="font-mono font-semibold text-white">{service.agentConfig.deployedByAgentName}</span>
              </div>
            )}

            <div>
              <label className="text-xs text-zinc-400">Agent Role / Description</label>
              <input
                value={agentRole}
                onChange={(e) => setAgentRole(e.target.value)}
                placeholder="e.g., Coordinates sub-agents for repo triage"
                className="mt-1 w-full rounded-lg border border-[#2a2838] bg-[#0f0e15] px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
              />
            </div>

            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[#2a2838] bg-[#16151f] p-3.5">
              <input
                type="checkbox"
                checked={canDeployAgents}
                onChange={(e) => setCanDeployAgents(e.target.checked)}
                className="mt-0.5 accent-violet-500"
              />
              <div>
                <div className="text-xs font-semibold text-white">Allow this agent to deploy child agents</div>
                <div className="mt-0.5 text-[11px] text-zinc-400">
                  Injects TailRail&apos;s tailnet MCP endpoint so this agent can recursively spin up sibling/child agents.
                </div>
              </div>
            </label>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy === 'agent'}
                onClick={handleSaveAgent}
                className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-violet-500"
              >
                <Save className="h-3.5 w-3.5" />
                Save Agent Settings
              </button>
              <button
                type="button"
                onClick={() => onSpawnChildAgent(service.name)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/15 px-3.5 py-1.5 text-xs font-medium text-violet-200 hover:bg-violet-500/25"
              >
                <Bot className="h-3.5 w-3.5" />
                Deploy Child Agent as {service.name}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
