import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Monitor, Moon, Plus, Search, Sun } from 'lucide-react';
import { Button } from '@ui-sdk/react/button';
import {
  Menu,
  MenuContent,
  MenuGroupLabel,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from '@ui-sdk/react/menu';
import { OverlayHost } from '@ui-sdk/react/overlays';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import { useShortcut, useShortcutHint } from '@ui-sdk/react/shortcuts';
import { Tabs, TabsList, TabsTab } from '@ui-sdk/react/tabs';
import { toast } from '@ui-sdk/react/toast';
import { api } from './api';
import { CanvasView } from './components/CanvasView';
import { CommandPalette } from './components/CommandPalette';
import { CreateModal } from './components/CreateModal';
import { GatewayView } from './components/GatewayView';
import { McpAgentsView } from './components/McpAgentsView';
import { ProjectSetupWizard } from './components/ProjectSetupWizard';
import { ProjectsHubView } from './components/ProjectsHubView';
import { ServiceDrawer } from './components/ServiceDrawer';
import { engineName, engineVar } from './components/ui';
import type {
  CanvasEdge,
  GatewayEngine,
  GeneratedGatewayBundle,
  McpAuditEntry,
  Project,
  ProjectSummary,
  ProjectType,
  Service,
  SystemStatus,
} from '../shared/types';

type AppTab = 'projects' | 'canvas' | 'gateway' | 'mcp';
type Theme = 'system' | 'light' | 'dark';

function readTheme(): Theme {
  try {
    const t = localStorage.getItem('tailrail-theme');
    return t === 'light' || t === 'dark' ? t : 'system';
  } catch {
    return 'system';
  }
}

function applyTheme(theme: Theme) {
  const root = document.documentElement;
  if (theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme;
  try {
    if (theme === 'system') localStorage.removeItem('tailrail-theme');
    else localStorage.setItem('tailrail-theme', theme);
  } catch {
    // storage blocked; the choice lasts for this visit
  }
}

export function App() {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryingLoad, setRetryingLoad] = useState(false);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [edges, setEdges] = useState<CanvasEdge[]>([]);
  const [gatewayBundle, setGatewayBundle] = useState<GeneratedGatewayBundle | null>(null);
  const [audit, setAudit] = useState<McpAuditEntry[]>([]);

  const [activeTab, setActiveTab] = useState<AppTab>('projects');
  const [selectedServiceId, setSelectedServiceId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createParentAgent, setCreateParentAgent] = useState<string | null>(null);
  const [wizardState, setWizardState] = useState<{
    open: boolean;
    key: number;
    initialType?: ProjectType;
    initialGithubUrl?: string;
  }>({ open: false, key: 0 });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>(readTheme);

  const showToast = useCallback((msg: string, tone: 'ok' | 'err' = 'ok') => {
    if (tone === 'err') toast.error(msg);
    else toast.success(msg);
  }, []);

  const loadAll = useCallback(
    async (projectIdHint?: string | null) => {
      const [statusRes, projRes, auditRes] = await Promise.allSettled([
        api.getStatus(),
        api.listProjects(),
        api.getMcpAudit(),
      ]);

      if (statusRes.status === 'fulfilled') setStatus(statusRes.value);
      if (auditRes.status === 'fulfilled') setAudit(auditRes.value.entries);

      if (projRes.status === 'rejected') {
        setLoadError(projRes.reason instanceof Error ? projRes.reason.message : String(projRes.reason));
        return;
      }

      const list = projRes.value.projects;
      setProjects(list);
      setLoaded(true);

      const preferred = projectIdHint ?? activeProjectId;
      const validPreferred = preferred && list.some((p) => p.id === preferred) ? preferred : null;
      const targetId = validPreferred || list[0]?.id || null;

      if (targetId) {
        setActiveProjectId(targetId);
        try {
          const canvas = await api.getCanvas(targetId);
          setProject(canvas.project);
          setServices(canvas.services);
          setEdges(canvas.edges);
          setGatewayBundle(canvas.gatewayBundle);
          setLoadError(null);
        } catch (err) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      } else {
        setActiveProjectId(null);
        setProject(null);
        setServices([]);
        setEdges([]);
        setGatewayBundle(null);
        setLoadError(null);
      }
    },
    [activeProjectId],
  );

  const handleRetryLoad = async () => {
    setRetryingLoad(true);
    try {
      await loadAll(activeProjectId);
    } finally {
      setRetryingLoad(false);
    }
  };

  useEffect(() => {
    loadAll().catch((err) => showToast(err.message, 'err'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const es = new EventSource('/api/events');
    es.onmessage = (evt) => {
      try {
        const parsed = JSON.parse(evt.data);
        if (parsed.type && parsed.type !== 'connected') loadAll(activeProjectId).catch(() => {});
      } catch {
        // malformed SSE payloads are ignored
      }
    };
    return () => es.close();
  }, [activeProjectId, loadAll]);

  useShortcut('mod+k', () => setPaletteOpen((v) => !v), { description: 'Open command palette' });
  const paletteHint = useShortcutHint('mod+k');

  const handleSwitchProject = async (id: string) => {
    setSelectedServiceId(null);
    setActiveProjectId(id);
    await loadAll(id);
  };

  const handleOpenProject = async (id: string, serviceId?: string) => {
    await handleSwitchProject(id);
    setActiveTab('canvas');
    if (serviceId) setSelectedServiceId(serviceId);
  };

  const handleStartNewProject = (initialType?: ProjectType, initialGithubUrl?: string) => {
    setWizardState((prev) => ({ open: true, key: prev.key + 1, initialType, initialGithubUrl }));
  };

  const handleUpdateProject = async (
    projectId: string,
    patch: {
      name?: string;
      description?: string;
      environment?: 'production' | 'staging';
      gatewayEngine?: GatewayEngine;
      projectType?: ProjectType;
      githubUrl?: string | null;
      githubBranch?: string;
    },
  ) => {
    const { gatewayEngine, ...projectPatch } = patch;
    const current = projects.find((p) => p.id === projectId);
    if (Object.keys(projectPatch).length > 0) await api.updateProject(projectId, projectPatch);
    if (gatewayEngine && current && gatewayEngine !== current.gatewayEngine) {
      await api.switchGateway(projectId, gatewayEngine, true);
    }
    showToast('Project saved');
    await loadAll(activeProjectId);
  };

  const handleDeleteProject = async (projectId: string) => {
    try {
      await api.deleteProject(projectId);
      showToast('Project deleted, containers removed');
      const nextHint = activeProjectId === projectId ? null : activeProjectId;
      setSelectedServiceId(null);
      await loadAll(nextHint);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'err');
    }
  };

  const handleSwitchEngine = async (engine: GatewayEngine) => {
    if (!project) return;
    setBusyId('gateway');
    try {
      await api.switchGateway(project.id, engine, true);
      showToast(`Gateway switched to ${engineName(engine)}`);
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

  const moveTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const handleMoveService = (id: string, posX: number, posY: number) => {
    setServices((prev) => prev.map((s) => (s.id === id ? { ...s, posX, posY } : s)));
    const timers = moveTimers.current;
    clearTimeout(timers.get(id));
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id);
        api.updateService(id, { posX, posY }).catch(() => {});
      }, 250),
    );
  };

  const handleCreateService = async (payload: Record<string, unknown>) => {
    if (!project) return;
    const res = await api.createService(project.id, payload);
    showToast(`Added ${res.service.name}`);
    await loadAll(project.id);
    setActiveTab('canvas');
    setSelectedServiceId(res.service.id);
  };

  const selectedService = services.find((s) => s.id === selectedServiceId) || null;

  const tabs: Array<{ key: AppTab; label: string }> = [
    { key: 'projects', label: 'Projects' },
    { key: 'canvas', label: 'Map' },
    { key: 'gateway', label: 'Gateway' },
    { key: 'mcp', label: 'Agents' },
  ];

  const openCreate = () => {
    setCreateParentAgent(null);
    setCreateOpen(true);
  };

  const ts = status?.tailscale;
  const showPicker = !!project && activeTab !== 'projects' && projects.length > 0;
  const renderProjectPicker = (triggerClass: string) =>
    project ? (
      <Select
        value={project.id}
        onValueChange={(value) => {
          if (value) void handleSwitchProject(value);
        }}
        items={projects.map((p) => ({ value: p.id, label: p.name }))}
      >
        <SelectTrigger aria-label="Project" className={`${triggerClass} min-w-0 justify-start gap-2 overflow-hidden`}>
          <span
            aria-hidden="true"
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ background: engineVar(project.gatewayEngine) }}
          />
          <SelectValue className="min-w-0 flex-1 truncate text-left" />
        </SelectTrigger>
        <SelectContent>
          {projects.map((p) => (
            <SelectItem key={p.id} value={p.id}>
              {p.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    ) : null;


  return (
    <div className="flex h-full flex-col overflow-hidden">
      <header className="band shrink-0">
        <div className="flex h-14 items-center gap-2 px-3 sm:gap-4 sm:px-5">
          <button
            type="button"
            onClick={() => setActiveTab('projects')}
            className="flex shrink-0 items-center gap-2.5 rounded-md py-1 pr-1"
          >
            <BrandMark />
            <span
              className={`font-display text-[1rem] font-semibold tracking-[-0.01em] ${showPicker ? 'min-[400px]:max-sm:sr-only' : ''}`}
            >
              TailRail
            </span>
          </button>

          {showPicker && (
            <div className="hidden min-w-0 shrink items-center gap-1 min-[400px]:flex">
              <span aria-hidden="true" className="hidden h-6 w-px bg-band-dim/40 sm:block" />
              {renderProjectPicker('max-w-[11rem] sm:max-w-[15rem]')}
            </div>
          )}

          <Tabs
            value={activeTab}
            onValueChange={(value) => {
              if (value) setActiveTab(value as AppTab);
            }}
            className="hidden xl:flex"
          >
            <TabsList aria-label="Views">
              {tabs.map((t) => (
                <TabsTab key={t.key} value={t.key} disabled={t.key !== 'projects' && !project} className="band-tab">
                  {t.label}
                </TabsTab>
              ))}
            </TabsList>
          </Tabs>

          <div className="ml-auto flex shrink-0 items-center gap-2">
            <div
              className="hidden items-center gap-2 pr-1 text-[13px] text-band-dim xl:flex"
              title={
                ts?.online
                  ? `${ts.selfHostname} is online with ${ts.peerCount} peers`
                  : 'Tailscale is offline or not installed. Services are only reachable from this machine.'
              }
            >
              <span className="lamp" data-status={ts?.online ? 'running' : 'stopped'} aria-hidden="true" />
              {ts?.online ? (
                <span>
                  <span className="text-band-ink">{ts.selfHostname}</span>{' '}
                  <span className="font-mono text-[13px]">{ts.selfTailscaleIp}</span>
                </span>
              ) : (
                <span>This machine only</span>
              )}
            </div>

            <Button
              onClick={() => setPaletteOpen(true)}
              aria-keyshortcuts={paletteHint.ariaKeyshortcuts}
              className="hidden gap-2 lg:inline-flex"
            >
              <Search aria-hidden="true" />
              <span className="font-medium">Search</span>
              <kbd aria-hidden="true">{paletteHint.text}</kbd>
            </Button>
            <Button
              onClick={() => setPaletteOpen(true)}
              aria-label="Search"
              className="lg:hidden"
            >
              <Search aria-hidden="true" />
            </Button>

            <Menu>
              <MenuTrigger aria-label="Theme" className="band-icon">
                {theme === 'dark' ? (
                  <Moon aria-hidden="true" />
                ) : theme === 'light' ? (
                  <Sun aria-hidden="true" />
                ) : (
                  <Monitor aria-hidden="true" />
                )}
              </MenuTrigger>
              <MenuContent>
                <MenuRadioGroup
                  value={theme}
                  onValueChange={(value) => {
                    const next = (value as Theme) || 'system';
                    setTheme(next);
                    applyTheme(next);
                  }}
                >
                  <MenuGroupLabel>Theme</MenuGroupLabel>
                  <MenuRadioItem value="system">
                    <MenuItemIndicator />
                    Match system
                  </MenuRadioItem>
                  <MenuRadioItem value="light">
                    <MenuItemIndicator />
                    Light
                  </MenuRadioItem>
                  <MenuRadioItem value="dark">
                    <MenuItemIndicator />
                    Dark
                  </MenuRadioItem>
                </MenuRadioGroup>
              </MenuContent>
            </Menu>

            {activeTab === 'projects' || !project ? (
              <Button data-variant="solid" className="max-[399px]:px-2.5" onClick={() => handleStartNewProject()}>
                <Plus aria-hidden="true" />
                <span className="hidden sm:inline">New project</span>
                <span className="max-[399px]:sr-only sm:hidden">New</span>
              </Button>
            ) : (
              <Button data-variant="solid" className="max-[399px]:px-2.5" onClick={openCreate}>
                <Plus aria-hidden="true" />
                <span className="hidden sm:inline">Add service</span>
                <span className="max-[399px]:sr-only sm:hidden">Add</span>
              </Button>
            )}
          </div>
        </div>

        {showPicker && (
          <div className="border-t border-band-dim/20 px-3 py-1.5 min-[400px]:hidden">
            {renderProjectPicker('w-full max-w-none')}
          </div>
        )}

        <Tabs
          value={activeTab}
          onValueChange={(value) => {
            if (value) setActiveTab(value as AppTab);
          }}
          className="flex flex-row items-center border-t border-band-dim/20 px-3 sm:px-5 xl:hidden"
        >
          <TabsList aria-label="Views" className="scroll-x">
            {tabs.map((t) => (
              <TabsTab key={t.key} value={t.key} disabled={t.key !== 'projects' && !project} className="band-tab-sm">
                {t.label}
              </TabsTab>
            ))}
          </TabsList>
        </Tabs>
      </header>

      <main className="relative min-h-0 flex-1">
        {activeTab === 'projects' ? (
          <ProjectsHubView
            projects={projects}
            status={status}
            loaded={loaded}
            loadError={loadError}
            retryingLoad={retryingLoad}
            activeProjectId={activeProjectId}
            onRetryLoad={() => void handleRetryLoad()}
            onOpenProject={(id, serviceId) => void handleOpenProject(id, serviceId)}
            onStartNewProject={handleStartNewProject}
            onUpdateProject={handleUpdateProject}
            onDeleteProject={handleDeleteProject}
          />
        ) : !project ? (
          <div className="flex h-full items-center justify-center text-ink-3">Loading the map</div>
        ) : activeTab === 'canvas' ? (
          <CanvasView
            project={project}
            services={services}
            edges={edges}
            status={status}
            selectedServiceId={selectedServiceId}
            onSelectService={setSelectedServiceId}
            onMoveService={handleMoveService}
            onOpenGateway={() => setActiveTab('gateway')}
            onDeployGateway={handleDeployGateway}
            onQuickDeployService={handleQuickDeployService}
            onOpenCreate={openCreate}
            busyId={busyId}
          />
        ) : activeTab === 'gateway' ? (
          <GatewayView
            project={project}
            services={services}
            gatewayBundle={gatewayBundle}
            status={status}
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
      </main>

      {project && (
        <ServiceDrawer
          project={project}
          service={activeTab === 'canvas' ? selectedService : null}
          gatewayBusy={busyId === 'gateway'}
          onClose={() => setSelectedServiceId(null)}
          onRefresh={() => loadAll(activeProjectId)}
          onDeployGateway={handleDeployGateway}
          onSpawnChildAgent={(parentName) => {
            setCreateParentAgent(parentName);
            setCreateOpen(true);
          }}
          onToast={showToast}
        />
      )}

      <ProjectSetupWizard
        key={wizardState.key}
        open={wizardState.open}
        status={status}
        initialProjectType={wizardState.initialType}
        initialGithubUrl={wizardState.initialGithubUrl}
        onClose={() => setWizardState((prev) => ({ ...prev, open: false }))}
        onComplete={async (createdProj, createdSvc, outcome) => {
          setWizardState((prev) => ({ ...prev, open: false }));
          await loadAll(createdProj.id);
          setActiveProjectId(createdProj.id);
          setSelectedServiceId(createdSvc?.id ?? null);
          setActiveTab('canvas');
          if (outcome === 'partial') {
            showToast(`Launched ${createdProj.name}. The route isn’t live yet.`);
          } else if (outcome === 'failed') {
            showToast(`Created ${createdProj.name}, but the service didn’t start.`, 'err');
          } else {
            showToast(`Launched ${createdProj.name}`);
          }
        }}
      />

      {project && (
        <CreateModal
          key={`${createOpen}-${createParentAgent ?? ''}`}
          open={createOpen}
          project={project}
          defaultParentAgent={createParentAgent}
          onClose={() => setCreateOpen(false)}
          onSubmit={handleCreateService}
        />
      )}

      <CommandPalette
        open={paletteOpen}
        projects={projects}
        services={services}
        activeEngine={project?.gatewayEngine ?? 'nitro'}
        onOpenChange={setPaletteOpen}
        onSelectService={setSelectedServiceId}
        onOpenProject={(id) => void handleOpenProject(id)}
        onOpenCreate={openCreate}
        onOpenNewProject={() => handleStartNewProject()}
        onNavigateTab={setActiveTab}
        hasProject={!!project}
      />

      <OverlayHost />
    </div>
  );
}

function BrandMark() {
  return (
    <svg width="26" height="26" viewBox="0 0 28 28" aria-hidden="true">
      <rect width="28" height="28" rx="7" style={{ fill: 'var(--color-band-ink)' }} />
      <path
        d="M5 19 H10.5 L17.5 9 H23"
        fill="none"
        style={{ stroke: 'var(--color-band)' }}
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="6" cy="19" r="2.75" style={{ fill: 'var(--color-band-ink)', stroke: 'var(--color-band)' }} strokeWidth="2" />
      <circle cx="22" cy="9" r="2.75" style={{ fill: 'var(--color-band-ink)', stroke: 'var(--color-band)' }} strokeWidth="2" />
    </svg>
  );
}
