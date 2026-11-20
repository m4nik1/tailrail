import React, { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  ChevronDown,
  Command,
  Flame,
  Layers,
  Plus,
  Server,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { api } from './api';
import { CanvasView } from './components/CanvasView';
import { CommandPalette } from './components/CommandPalette';
import { CreateModal } from './components/CreateModal';
import { GatewayView } from './components/GatewayView';
import { McpAgentsView } from './components/McpAgentsView';
import { ServiceDrawer } from './components/ServiceDrawer';
import type {
  CanvasEdge,
  GatewayEngine,
  GeneratedGatewayBundle,
  McpAuditEntry,
  Project,
  Service,
  SystemStatus,
} from '../shared/types';

export function App() {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [edges, setEdges] = useState<CanvasEdge[]>([]);
  const [gatewayBundle, setGatewayBundle] = useState<GeneratedGatewayBundle | null>(null);
  const [audit, setAudit] = useState<McpAuditEntry[]>([]);

  const [activeTab, setActiveTab] = useState<'canvas' | 'gateway' | 'mcp'>('canvas');
  const [selectedServiceId, setSelectedServiceId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createParentAgent, setCreateParentAgent] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; tone: 'ok' | 'err' } | null>(null);

  const showToast = useCallback((msg: string, tone: 'ok' | 'err' = 'ok') => {
    setToast({ msg, tone });
    setTimeout(() => setToast((t) => (t?.msg === msg ? null : t)), 3500);
  }, []);

  const loadAll = useCallback(async (projectIdHint?: string | null) => {
    const [st, projRes, auditRes] = await Promise.all([
      api.getStatus(),
      api.listProjects(),
      api.getMcpAudit(),
    ]);
    setStatus(st);
    setProjects(projRes.projects);
    setAudit(auditRes.entries);

    const targetId = projectIdHint || activeProjectId || projRes.projects[0]?.id;
    if (targetId) {
      setActiveProjectId(targetId);
      const canvas = await api.getCanvas(targetId);
      setProject(canvas.project);
      setServices(canvas.services);
      setEdges(canvas.edges);
      setGatewayBundle(canvas.gatewayBundle);
    }
  }, [activeProjectId]);

  useEffect(() => {
    loadAll().catch((err) => showToast(err.message, 'err'));
  }, []);

  // Subscribe to SSE realtime events (so MCP agent calls update the canvas live!)
  useEffect(() => {
    const es = new EventSource('/api/events');
    es.onmessage = (evt) => {
      try {
        const parsed = JSON.parse(evt.data);
        if (parsed.type && parsed.type !== 'connected') {
          loadAll(activeProjectId).catch(() => {});
        }
      } catch {
        // ignore
      }
    };
    return () => es.close();
  }, [activeProjectId, loadAll]);

  // Cmd/Ctrl + K Command Palette
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleSwitchProject = async (id: string) => {
    setSelectedServiceId(null);
    setActiveProjectId(id);
    await loadAll(id);
  };

  const handleSwitchEngine = async (engine: GatewayEngine) => {
    if (!project) return;
    setBusyId('gateway');
    try {
      const res = await api.switchGateway(project.id, engine, true);
      showToast(`Switched gateway to ${engine.toUpperCase()} — ${res.log}`);
      await loadAll(project.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeployGateway = async () => {
    if (!project) return;
    setBusyId('gateway');
    try {
      const res = await api.deployGateway(project.id);
      showToast(res.log);
      await loadAll(project.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setBusyId(null);
    }
  };

  const handleQuickDeployService = async (serviceId: string) => {
    setBusyId(serviceId);
    try {
      const res = await api.serviceAction(serviceId, 'redeploy');
      showToast(res.message, res.ok ? 'ok' : 'err');
      await loadAll(activeProjectId);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setBusyId(null);
    }
  };

  const handleMoveService = async (id: string, posX: number, posY: number) => {
    setServices((prev) => prev.map((s) => (s.id === id ? { ...s, posX, posY } : s)));
    await api.updateService(id, { posX, posY }).catch(() => {});
  };

  const handleCreateService = async (payload: Record<string, unknown>) => {
    if (!project) return;
    const res = await api.createService(project.id, payload);
    showToast(`Deployed "${res.service.name}" (${res.service.status})`);
    await loadAll(project.id);
    setSelectedServiceId(res.service.id);
  };

  const selectedService = services.find((s) => s.id === selectedServiceId) || null;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#100f14] text-[#ecebf0]">
      {/* Railway-style Top Navigation Bar */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[#242230] bg-[#13121b] px-4">
        {/* Left: Brand + Project + Environment */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-violet-500 to-fuchsia-600 text-sm font-bold text-white shadow">
              TR
            </div>
            <span className="text-sm font-semibold tracking-tight text-white">TailRail</span>
          </div>

          <span className="text-zinc-600">/</span>

          {project && (
            <div className="relative flex items-center gap-2">
              <select
                value={project.id}
                onChange={(e) => handleSwitchProject(e.target.value)}
                className="appearance-none rounded-lg border border-[#2b293a] bg-[#1a1925] py-1 pl-2.5 pr-7 text-xs font-semibold text-white focus:border-violet-500 focus:outline-none"
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none -ml-6 h-3.5 w-3.5 text-zinc-400" />

              <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                {project.environment}
              </span>
            </div>
          )}
        </div>

        {/* Center: Railway View Tabs */}
        <nav className="flex items-center gap-1 rounded-xl border border-[#252332] bg-[#0e0d14] p-1">
          <button
            type="button"
            onClick={() => setActiveTab('canvas')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              activeTab === 'canvas' ? 'bg-[#232134] text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            Architecture
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('gateway')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              activeTab === 'gateway' ? 'bg-[#232134] text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {project?.gatewayEngine === 'nginx' ? (
              <Server className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <Flame className="h-3.5 w-3.5 text-violet-400" />
            )}
            Gateway ({project?.gatewayEngine === 'nginx' ? 'Nginx' : 'Nitro'})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('mcp')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              activeTab === 'mcp' ? 'bg-[#232134] text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Bot className="h-3.5 w-3.5 text-fuchsia-400" />
            MCP &amp; Agents
          </button>
        </nav>

        {/* Right: Tailnet Status + Cmd+K + Create */}
        <div className="flex items-center gap-2">
          <div
            title={
              status?.tailscale.online
                ? `Tailnet: ${status.tailscale.tailnetDomain}`
                : 'Tailscale offline or unavailable'
            }
            className="hidden items-center gap-1.5 rounded-lg border border-[#272536] bg-[#181722] px-2.5 py-1.5 text-[11px] sm:flex"
          >
            {status?.tailscale.online ? (
              <>
                <Wifi className="h-3.5 w-3.5 text-emerald-400" />
                <span className="font-mono text-zinc-300">{status.tailscale.selfTailscaleIp}</span>
              </>
            ) : (
              <>
                <WifiOff className="h-3.5 w-3.5 text-zinc-500" />
                <span className="text-zinc-400">Local</span>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="hidden items-center gap-1 rounded-lg border border-[#2a2838] bg-[#181722] px-2.5 py-1.5 text-xs text-zinc-400 hover:border-zinc-500 hover:text-zinc-200 md:inline-flex"
          >
            <Command className="h-3 w-3" />K
          </button>

          <button
            type="button"
            onClick={() => {
              setCreateParentAgent(null);
              setCreateOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-500"
          >
            <Plus className="h-3.5 w-3.5" />
            Create
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="relative flex-1 overflow-hidden">
        {!project ? (
          <div className="flex h-full items-center justify-center text-sm text-zinc-400">
            Loading TailRail canvas...
          </div>
        ) : activeTab === 'canvas' ? (
          <CanvasView
            project={project}
            services={services}
            edges={edges}
            status={status}
            selectedServiceId={selectedServiceId}
            onSelectService={setSelectedServiceId}
            onMoveService={handleMoveService}
            onSwitchEngine={handleSwitchEngine}
            onDeployGateway={handleDeployGateway}
            onQuickDeployService={handleQuickDeployService}
            onOpenCreate={() => {
              setCreateParentAgent(null);
              setCreateOpen(true);
            }}
            busyId={busyId}
          />
        ) : activeTab === 'gateway' ? (
          <GatewayView
            project={project}
            gatewayBundle={gatewayBundle}
            onSwitchEngine={handleSwitchEngine}
            onDeployGateway={handleDeployGateway}
            busy={busyId === 'gateway'}
          />
        ) : (
          <McpAgentsView
            project={project}
            services={services}
            audit={audit}
            status={status}
            onRefresh={() => loadAll(activeProjectId)}
            onToast={showToast}
          />
        )}

        {/* Right-Hand Railway Service Inspector Drawer */}
        {project && selectedService && activeTab === 'canvas' && (
          <ServiceDrawer
            project={project}
            service={selectedService}
            onClose={() => setSelectedServiceId(null)}
            onRefresh={() => loadAll(activeProjectId)}
            onSpawnChildAgent={(parentName) => {
              setCreateParentAgent(parentName);
              setCreateOpen(true);
            }}
            onToast={showToast}
          />
        )}
      </main>

      {/* Create Modal */}
      {createOpen && project && (
        <CreateModal
          project={project}
          defaultParentAgent={createParentAgent}
          onClose={() => setCreateOpen(false)}
          onSubmit={handleCreateService}
        />
      )}

      {/* Cmd+K Command Palette */}
      {paletteOpen && project && (
        <CommandPalette
          services={services}
          activeEngine={project.gatewayEngine}
          onClose={() => setPaletteOpen(false)}
          onSelectService={setSelectedServiceId}
          onSwitchEngine={handleSwitchEngine}
          onOpenCreate={() => {
            setCreateParentAgent(null);
            setCreateOpen(true);
          }}
          onNavigateTab={setActiveTab}
        />
      )}

      {/* Toast */}
      {toast && (
        <div
          className={`fixed bottom-4 right-4 z-50 rounded-xl border px-4 py-2.5 text-xs font-medium shadow-xl backdrop-blur ${
            toast.tone === 'err'
              ? 'border-rose-500/40 bg-rose-950/90 text-rose-100'
              : 'border-violet-500/40 bg-[#1a1829]/95 text-violet-100'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}
