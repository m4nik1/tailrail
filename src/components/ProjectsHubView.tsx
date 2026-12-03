import React, { useMemo, useState } from 'react';
import { FolderGit2, GitBranch, MoreHorizontal, Search } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@ui-sdk/react/alert-dialog';
import { Button } from '@ui-sdk/react/button';
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/react/dialog';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@ui-sdk/react/menu';
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import type {
  GatewayEngine,
  ProjectServiceSummary,
  ProjectSummary,
  ProjectType,
  SystemStatus,
} from '../../shared/types';
import {
  Callout,
  CopyButton,
  engineName,
  engineVar,
  getProjectTypeMeta,
  isGatewayRouted,
  isReachable,
  isSidecarService,
  LineBullet,
  livePublicUrl,
  PageHead,
  PROJECT_TYPES,
  ProjectTypeIcon,
  routeState,
  SectionHead,
  STATUS_LABEL,
  STATUS_TEXT,
} from './ui';

export { PROJECT_TYPES, getProjectTypeMeta, ProjectTypeIcon } from './ui';

function formatRepoLabel(url: string): string {
  return url
    .replace(/^https?:\/\/(www\.)?github\.com\//i, '')
    .replace(/^git@github\.com:/i, '')
    .replace(/\.git$/i, '');
}

function repoBrowseHref(url: string): string {
  if (/^https?:\/\//i.test(url)) return url.replace(/\.git$/i, '');
  const sshMatch = url.match(/^git@([^:]+):(.+?)(?:\.git)?$/i);
  if (sshMatch) return `https://${sshMatch[1]}/${sshMatch[2]}`;
  return url;
}

type ProjectPatch = {
  name?: string;
  description?: string;
  environment?: 'production' | 'staging';
  gatewayEngine?: GatewayEngine;
  projectType?: ProjectType;
  githubUrl?: string | null;
  githubBranch?: string;
};

interface ProjectsHubViewProps {
  projects: ProjectSummary[];
  status: SystemStatus | null;
  loaded: boolean;
  loadError: string | null;
  retryingLoad?: boolean;
  activeProjectId: string | null;
  onRetryLoad: () => void;
  onOpenProject: (projectId: string, serviceId?: string) => void;
  onStartNewProject: (initialType?: ProjectType, initialGithubUrl?: string) => void;
  onUpdateProject: (projectId: string, patch: ProjectPatch) => Promise<void>;
  onDeleteProject: (projectId: string) => Promise<void>;
}

export function ProjectsHubView({
  projects,
  status,
  loaded,
  loadError,
  retryingLoad = false,
  activeProjectId,
  onRetryLoad,
  onOpenProject,
  onStartNewProject,
  onUpdateProject,
  onDeleteProject,
}: ProjectsHubViewProps) {
  const [filterType, setFilterType] = useState<'all' | ProjectType>('all');
  const [query, setQuery] = useState('');
  const [quickRepoUrl, setQuickRepoUrl] = useState('');
  const [editingProject, setEditingProject] = useState<ProjectSummary | null>(null);
  const [deletingProject, setDeletingProject] = useState<ProjectSummary | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const filteredProjects = useMemo(() => {
    const q = query.trim().toLowerCase();
    return projects.filter((p) => {
      if (filterType !== 'all' && (p.projectType || 'web-app') !== filterType) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        (p.githubUrl ?? '').toLowerCase().includes(q) ||
        p.services.some((s) => s.name.toLowerCase().includes(q))
      );
    });
  }, [projects, filterType, query]);

  // The key lists only what the visible lines actually use.
  const legend = useMemo(() => {
    const all = filteredProjects.flatMap((p) => p.services.map((svc) => ({ p, svc })));
    const unliveGateway = all.filter(({ p, svc }) => isGatewayRouted(svc, p) && routeState(svc, p) !== 'live');
    return {
      running: all.some(({ svc }) => svc.status === 'running'),
      failed: all.some(({ svc }) => svc.status === 'failed'),
      idle: all.some(({ svc }) => svc.status !== 'running' && svc.status !== 'failed'),
      nitro: filteredProjects.some((p) => p.gatewayEngine === 'nitro'),
      nginx: filteredProjects.some((p) => p.gatewayEngine === 'nginx'),
      unliveRoute:
        unliveGateway.length === 0
          ? null
          : unliveGateway.some(({ p }) => p.gatewayEngine === 'nitro')
            ? ('nitro' as const)
            : ('nginx' as const),
      direct: all.some(({ p, svc }) => !isGatewayRouted(svc, p)),
      sidecar: all.some(({ p, svc }) => isSidecarService(svc, p)),
    };
  }, [filteredProjects]);

  const totalServices = projects.reduce((sum, p) => sum + p.serviceCount, 0);
  const totalRunning = projects.reduce((sum, p) => sum + p.runningCount, 0);
  const ts = status?.tailscale;
  const mcpUrl = status?.mcpTailscaleUrl || status?.mcpHttpUrl || '';

  const handleQuickRepoSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onStartNewProject('web-app', quickRepoUrl.trim() || undefined);
    setQuickRepoUrl('');
  };

  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[72rem] px-4 pt-8 pb-16 sm:px-8 sm:pt-12">
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-end">
          <PageHead title="Projects">
            {loadError && !loaded ? (
              <p>Couldn’t load projects.</p>
            ) : loaded ? (
              <p>
                {plural(totalServices, 'service', 'services')} across {plural(projects.length, 'project', 'projects')},{' '}
                {totalRunning} running.{' '}
                {ts?.online ? (
                  <>
                    Routed privately over <span className="font-mono text-[14px] text-ink">{ts.tailnetDomain}</span>.
                  </>
                ) : (
                  'Tailscale is offline, so services are only reachable from this machine.'
                )}
              </p>
            ) : (
              <p>Reading your projects</p>
            )}
          </PageHead>

          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-xl border border-rule bg-sheet p-4 text-[14px] shadow-[var(--shadow-xs)]">
            <dt className="text-ink-3">Tailscale</dt>
            <dd className="flex min-w-0 items-center gap-2 text-ink">
              <span className="lamp" data-status={ts?.online ? 'running' : 'stopped'} aria-hidden="true" />
              {ts?.online ? `Online, ${plural(ts.peerCount, 'peer', 'peers')}` : 'Offline'}
            </dd>
            <dt className="text-ink-3">Docker</dt>
            <dd className="flex items-center gap-2 text-ink">
              <span className="lamp" data-status={status?.dockerAvailable ? 'running' : 'failed'} aria-hidden="true" />
              {status?.dockerAvailable ? `Version ${status.dockerVersion || 'unknown'}` : 'Not reachable'}
            </dd>
            <dt className="text-ink-3">MCP</dt>
            <dd className="flex min-w-0 items-center gap-1 text-ink">
              <span className="truncate font-mono text-[13px]" title={mcpUrl}>
                {mcpUrl.replace(/^https?:\/\//, '') || 'Starting'}
              </span>
              {mcpUrl && <CopyButton text={mcpUrl} label="Copy MCP endpoint" className="-my-1" />}
            </dd>
          </dl>
        </div>


        <section aria-labelledby="lines-head" className="mt-10">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <h2 id="lines-head" className="font-display text-[1.125rem] leading-tight font-semibold text-ink">
              All projects
            </h2>
            {projects.length > 1 && (
            <div className="flex min-w-0 items-center gap-2">
              <Select
                value={filterType}
                onValueChange={(value) => {
                  if (value) setFilterType(value as 'all' | ProjectType);
                }}
                items={[
                  { value: 'all', label: 'All types' },
                  ...PROJECT_TYPES.map((pt) => ({ value: pt.type, label: pt.label })),
                ]}
              >
                <SelectTrigger aria-label="Filter by project type" className="w-36 shrink-0 justify-between">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All types</SelectItem>
                  {PROJECT_TYPES.map((pt) => (
                    <SelectItem key={pt.type} value={pt.type}>
                      {pt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="relative min-w-0 flex-1 sm:w-56 sm:flex-none">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-ink-3"
                  aria-hidden="true"
                />
                <Input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Find a project or service"
                  aria-label="Find a project or service"
                  className="w-full pl-8"
                />
              </div>
            </div>
            )}
          </div>

          {loadError && (
            <div className="mt-4">
              <Callout tone="bad" title="Couldn’t load projects.">
                <p className="[overflow-wrap:anywhere]">{loadError}</p>
                <div className="mt-3">
                  <Button data-size="sm" disabled={retryingLoad} onClick={onRetryLoad}>
                    {retryingLoad ? 'Retrying' : 'Retry'}
                  </Button>
                </div>
              </Callout>
            </div>
          )}

          {!loaded ? (
            !loadError && <div className="mt-4 h-48 rounded-xl border border-rule bg-sheet" aria-hidden="true" />
          ) : filteredProjects.length === 0 ? (
            <div className="mt-4 rounded-xl border border-dashed border-rule-strong bg-sheet px-6 py-12 text-center">
              <p className="font-display text-[1rem] font-semibold text-ink">
                {projects.length === 0 ? 'No projects yet' : 'Nothing matches'}
              </p>
              <p className="mx-auto mt-1 max-w-md text-ink-2">
                {projects.length === 0
                  ? 'Paste a GitHub URL below, or pick a project type.'
                  : 'Clear the search or set the filter back to All types.'}
              </p>
              {projects.length > 0 && (
                <Button
                  className="mt-4"
                  onClick={() => {
                    setQuery('');
                    setFilterType('all');
                  }}
                >
                  Show all projects
                </Button>
              )}
            </div>
          ) : (
            <ol className="mt-4 divide-y divide-rule overflow-hidden rounded-xl border border-rule bg-sheet">
              {filteredProjects.map((proj, idx) => (
                <ProjectLine
                  key={proj.id}
                  project={proj}
                  index={idx}
                  host={ts?.online ? ts.selfTailscaleIp : '127.0.0.1'}
                  onOpen={() => onOpenProject(proj.id)}
                  onOpenService={(serviceId) => onOpenProject(proj.id, serviceId)}
                  onEdit={() => setEditingProject(proj)}
                  onDelete={() => setDeletingProject(proj)}
                />
              ))}
            </ol>
          )}

          {loaded && filteredProjects.length > 0 && (
            <ul aria-label="Station key" className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-ink-3">
              {legend.running && (
                <li className="flex items-center gap-2">
                  <StationDot status="running" color="var(--color-ink-3)" small />
                  Running
                </li>
              )}
              {legend.idle && (
                <li className="flex items-center gap-2">
                  <StationDot status="idle" color="var(--color-ink-3)" small />
                  Not running
                </li>
              )}
              {legend.failed && (
                <li className="flex items-center gap-2">
                  <StationDot status="failed" color="var(--color-ink-3)" small />
                  Failed
                </li>
              )}
              {legend.nitro && (
                <li className="flex items-center gap-2">
                  <span className="h-1 w-5 rounded-full bg-nitro" aria-hidden="true" />
                  Nitro route
                </li>
              )}
              {legend.nginx && (
                <li className="flex items-center gap-2">
                  <span className="h-1 w-5 rounded-full bg-nginx" aria-hidden="true" />
                  Nginx route
                </li>
              )}
              {legend.unliveRoute && (
                <li className="flex items-center gap-2">
                  <span
                    className={`h-1 w-5 rounded-full opacity-45 ${legend.unliveRoute === 'nginx' ? 'bg-nginx' : 'bg-nitro'}`}
                    aria-hidden="true"
                  />
                  Route not live yet
                </li>
              )}
              {legend.direct && (
                <li className="flex items-center gap-2">
                  <span className="h-1 w-5 rounded-full bg-rule-strong" aria-hidden="true" />
                  Not routed by the gateway
                </li>
              )}
              {legend.sidecar && (
                <li className="flex items-center gap-2">
                  <span className="h-3.5 w-3.5 rounded-full border-[3px] border-sidecar bg-sheet" aria-hidden="true" />
                  Own tailnet address
                </li>
              )}
            </ul>
          )}
        </section>

        {loaded && projects.length === 0 && (
          <form
            onSubmit={handleQuickRepoSubmit}
            className="mt-12 flex flex-col gap-2 sm:flex-row sm:items-end"
          >
            <Field className="min-w-0 flex-1">
              <FieldLabel>Deploy a GitHub repository</FieldLabel>
              <div className="relative">
                <FolderGit2
                  className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-ink-3"
                  aria-hidden="true"
                />
                <Input
                  type="text"
                  value={quickRepoUrl}
                  onChange={(e) => setQuickRepoUrl(e.target.value)}
                  placeholder="github.com/owner/repo"
                  className="h-10 w-full pl-9 font-mono"
                />
              </div>
            </Field>
            <Button type="submit" data-variant="solid" className="h-10 shrink-0 px-5">
              Set up
            </Button>
          </form>
        )}

        {loaded && projects.length === 0 && (
          <section aria-labelledby="types-head" className="mt-12">
            <SectionHead title={<span id="types-head">Start from a project type</span>}>
              <p className="text-ink-3">Each one presets the Docker build and the route.</p>
            </SectionHead>
            <div className="mt-4 grid gap-px overflow-hidden rounded-xl border border-rule bg-rule sm:grid-cols-2 lg:grid-cols-3">
              {PROJECT_TYPES.map((pt) => (
                <button
                  key={pt.type}
                  type="button"
                  onClick={() => onStartNewProject(pt.type)}
                  className="group flex items-start gap-3.5 bg-sheet p-5 text-left transition-colors hover:bg-well"
                >
                  <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 border-ink text-ink">
                    <ProjectTypeIcon type={pt.type} className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block font-display text-[1rem] leading-tight font-semibold text-ink">
                      {pt.label}
                    </span>
                    <span className="mt-1 block text-[14px] leading-snug text-ink-2">{pt.summary}</span>
                    <span className="mt-2 block text-[13px] text-ink-3">
                      Listens on <span className="font-mono">:{pt.defaultPort}</span>
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

      </div>

      {editingProject && (
        <EditProjectDialog
          project={editingProject}
          onClose={() => setEditingProject(null)}
          onSave={async (patch) => {
            await onUpdateProject(editingProject.id, patch);
            setEditingProject(null);
          }}
        />
      )}

      <AlertDialog
        open={!!deletingProject}
        onOpenChange={(open) => {
          if (!open && !deleteBusy) setDeletingProject(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent className="w-[min(28rem,calc(100vw-2rem))]">
          <div className="flex flex-col gap-2">
            <AlertDialogTitle>Delete {deletingProject?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Stops and removes its {deletingProject?.serviceCount ?? 0} services, their sidecars, the gateway container
              and the generated config. This can’t be undone.
            </AlertDialogDescription>
          </div>
          <div className="flex justify-end gap-2">
            <AlertDialogClose disabled={deleteBusy}>Keep project</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              data-variant="destructive"
              data-agent-confirm="Deletes the project and removes all of its containers"
              disabled={deleteBusy}
              onClick={async () => {
                if (!deletingProject) return;
                setDeleteBusy(true);
                try {
                  await onDeleteProject(deletingProject.id);
                } finally {
                  setDeleteBusy(false);
                  setDeletingProject(null);
                }
              }}
            >
              {deleteBusy ? 'Deleting' : 'Delete project'}
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function StationDot({
  status,
  color,
  small = false,
}: {
  status: ProjectServiceSummary['status'];
  color: string;
  small?: boolean;
}) {
  const size = small ? 12 : 16;
  const fill =
    status === 'running'
      ? 'var(--color-ok)'
      : status === 'failed'
        ? 'var(--color-bad)'
        : status === 'deploying'
          ? 'var(--color-warn)'
          : null;
  return (
    <span
      aria-hidden="true"
      className="relative z-[1] flex shrink-0 items-center justify-center rounded-full bg-sheet"
      style={{ width: size, height: size, boxShadow: `inset 0 0 0 ${small ? 2.5 : 3.5}px ${color}` }}
    >
      {fill && (
        <span
          className={`rounded-full ${status === 'deploying' ? 'lamp' : ''}`}
          data-status={status === 'deploying' ? 'deploying' : undefined}
          style={{ width: small ? 4 : 6, height: small ? 4 : 6, background: fill, boxShadow: 'none' }}
        />
      )}
    </span>
  );
}

function ProjectLine({
  project,
  index,
  host,
  onOpen,
  onOpenService,
  onEdit,
  onDelete,
}: {
  project: ProjectSummary;
  index: number;
  host: string;
  onOpen: () => void;
  onOpenService: (serviceId: string) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const meta = getProjectTypeMeta(project.projectType);
  const line = engineVar(project.gatewayEngine);
  const services = project.services;
  // The gateway line only runs into stations it actually routes; other stations hang off a grey spur.
  const segmentInto = (svc: ProjectServiceSummary | undefined) =>
    svc && !isGatewayRouted(svc, project) ? 'var(--color-rule-strong)' : line;
  const gatewayUp = project.gatewayStatus === 'running';
  const segmentOpacity = (svc: ProjectServiceSummary | undefined) => (svc && isReachable(svc, project) ? 1 : 0.45);
  const primaryService = services.find((svc) => svc.publicUrl === project.primaryUrl);
  const primaryLiveUrl = primaryService ? livePublicUrl(primaryService, project) : null;

  return (
    <li className="px-4 py-5 sm:px-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <LineBullet color={line}>
          {engineName(project.gatewayEngine)} <span className="ml-1 font-mono font-medium">:{project.gatewayPort}</span>
        </LineBullet>
        <h3 className="min-w-0 font-display text-[1.125rem] leading-none font-semibold text-ink">
          <button type="button" onClick={onOpen} className="truncate rounded-sm text-left hover:underline">
            {project.name}
          </button>
        </h3>
        <span className={`text-[13px] font-semibold ${project.environment === 'production' ? 'text-ok' : 'text-warn'}`}>
          {project.environment === 'production' ? 'Production' : 'Staging'}
        </span>
        <span className="flex items-center gap-1.5 text-[13px] text-ink-3">
          <ProjectTypeIcon type={project.projectType} className="h-3.5 w-3.5" />
          {meta.label}
        </span>

        <div className="ml-auto flex items-center gap-1.5">
          <Menu
            onAction={(value) => {
              if (value === 'edit') onEdit();
              if (value === 'delete') onDelete();
            }}
          >
            <MenuTrigger aria-label={`More for ${project.name}`} data-variant="ghost">
              <MoreHorizontal aria-hidden="true" />
            </MenuTrigger>
            <MenuContent>
              <MenuItem value="edit">Edit project</MenuItem>
              <MenuSeparator />
              <MenuItem value="delete" className="text-bad">
                Delete project
              </MenuItem>
            </MenuContent>
          </Menu>
          <Button onClick={onOpen}>Open map</Button>
        </div>
      </div>

      {project.description && (
        <p className="mt-2 max-w-[70ch] text-[14px] leading-relaxed text-ink-2">{project.description}</p>
      )}

      <div className="-mx-1 mt-5 px-1 pb-1 md:overflow-x-auto md:[scrollbar-width:thin]">
        <ol aria-label={`${project.name} services`} className="flex flex-col md:min-w-max md:flex-row">
          <li className="relative flex gap-3 pb-4 md:block md:w-[8.5rem] md:shrink-0 md:pr-4 md:pb-0 lg:w-[9.5rem]">
            <span
              aria-hidden="true"
              className="line-grow absolute max-md:top-2 max-md:-bottom-2 max-md:left-[calc(1.0625rem-2px)] max-md:w-1 md:top-[6px] md:right-0 md:left-2 md:h-1 md:rounded-l-full"
              style={{
                background: segmentInto(services[0]),
                opacity: segmentOpacity(services[0]),
                animationDelay: `${index * 120}ms`,
              }}
            />
            <span
              aria-hidden="true"
              className="relative z-[1] block h-4 w-[2.125rem] shrink-0 rounded-full bg-sheet"
              style={{ boxShadow: `inset 0 0 0 3.5px var(--color-ink)` }}
            />
            <span className="min-w-0 max-md:-mt-px">
              <span className="block text-[14px] leading-tight font-semibold text-ink md:mt-2.5">Gateway</span>
              <span className="mt-0.5 flex items-center gap-x-2 text-[13px]" title={`${host}:${project.gatewayPort}`}>
                <span className={`font-medium ${gatewayUp ? STATUS_TEXT.running : STATUS_TEXT.stopped}`}>
                  {gatewayUp ? 'Running' : 'Stopped'}
                </span>
                <span className="font-mono text-ink-3">:{project.gatewayPort}</span>
              </span>
            </span>
          </li>
          {services.length === 0 ? (
            <li className="flex items-start pt-0 text-[14px] text-ink-3">
              <span className="mt-[-2px] md:pl-2">No stations yet. Open the map to add a service.</span>
            </li>
          ) : (
            services.map((svc, i) => {
              const last = i === services.length - 1;
              const sidecar = isSidecarService(svc, project);
              const tcp = svc.kind === 'database';
              const dotColor = sidecar ? 'var(--color-sidecar)' : tcp ? 'var(--color-ink-3)' : line;
              return (
                <li
                  key={svc.id}
                  className={`relative flex gap-3 md:block md:w-[8.5rem] md:shrink-0 md:pr-4 lg:w-[9.5rem] ${last ? '' : 'pb-4 md:pb-0'}`}
                >
                  {!last && (
                    <span
                      aria-hidden="true"
                      className="line-grow absolute max-md:top-2 max-md:-bottom-2 max-md:left-[calc(1.0625rem-2px)] max-md:w-1 md:top-[6px] md:right-0 md:left-2 md:h-1"
                      style={{
                        background: segmentInto(services[i + 1]),
                        opacity: segmentOpacity(services[i + 1]),
                        animationDelay: `${index * 120 + (i + 1) * 70}ms`,
                      }}
                    />
                  )}
                  <span className="flex w-[2.125rem] shrink-0 justify-center md:block md:w-auto">
                    <StationDot status={svc.status} color={dotColor} />
                  </span>
                  <span className="min-w-0 max-md:-mt-px">
                    <button
                      type="button"
                      onClick={() => onOpenService(svc.id)}
                      className="block max-w-full rounded-sm text-left text-[14px] leading-tight font-semibold text-ink hover:underline [overflow-wrap:anywhere] md:mt-2.5"
                      title={`Open ${svc.name}`}
                    >
                      {svc.name}
                    </button>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[13px]">
                      <span className={`font-medium whitespace-nowrap ${STATUS_TEXT[svc.status]}`}>{STATUS_LABEL[svc.status]}</span>
                      <span className="font-mono text-[13px] text-ink-3">:{svc.internalPort}</span>
                    </span>
                  </span>
                </li>
              );
            })
          )}
        </ol>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[13px] text-ink-3">
        {project.githubUrl ? (
          <a
            href={repoBrowseHref(project.githubUrl)}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-w-0 items-center gap-1.5 text-ink-2"
          >
            <FolderGit2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{formatRepoLabel(project.githubUrl)}</span>
            <span className="inline-flex items-center gap-1 font-mono text-[13px] text-ink-3">
              <GitBranch className="h-3 w-3" aria-hidden="true" />
              {project.githubBranch || 'main'}
            </span>
          </a>
        ) : (
          <span className="inline-flex items-center gap-1.5">
            <FolderGit2 className="h-3.5 w-3.5" aria-hidden="true" />
            No repository linked
          </span>
        )}
        <span>
          {project.runningCount} of {project.serviceCount} running
        </span>
        {project.primaryUrl &&
          (primaryLiveUrl && primaryLiveUrl.startsWith('http') ? (
            <a href={primaryLiveUrl} target="_blank" rel="noreferrer" className="min-w-0 truncate font-mono text-[13px]">
              {primaryLiveUrl.replace(/^https?:\/\//, '')}
            </a>
          ) : (
            <span className="min-w-0 truncate font-mono text-[13px]" title="Reachable once this service and its gateway route are live">
              {project.primaryUrl.replace(/^https?:\/\//, '')}
            </span>
          ))}
      </div>
    </li>
  );
}

function EditProjectDialog({
  project,
  onClose,
  onSave,
}: {
  project: ProjectSummary;
  onClose: () => void;
  onSave: (patch: ProjectPatch) => Promise<void>;
}) {
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [projectType, setProjectType] = useState<ProjectType>(project.projectType || 'web-app');
  const [environment, setEnvironment] = useState<'production' | 'staging'>(project.environment);
  const [gatewayEngine, setGatewayEngine] = useState<GatewayEngine>(project.gatewayEngine);
  const [githubUrl, setGithubUrl] = useState(project.githubUrl || '');
  const [githubBranch, setGithubBranch] = useState(project.githubBranch || 'main');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await onSave({
        name: name.trim(),
        description: description.trim(),
        projectType,
        environment,
        gatewayEngine,
        githubUrl: githubUrl.trim() || null,
        githubBranch: githubBranch.trim() || 'main',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogBackdrop />
      <DialogContent className="w-[min(34rem,calc(100vw-2rem))]">
        <div className="flex flex-col gap-1">
          <DialogTitle>Edit {project.name}</DialogTitle>
          <DialogDescription>Switching the gateway engine redeploys the gateway container.</DialogDescription>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <Field>
            <FieldLabel>Name</FieldLabel>
            <Input required value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field>
            <FieldLabel>Description</FieldLabel>
            <Input value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel>Project type</FieldLabel>
              <Select
                value={projectType}
                onValueChange={(v) => v && setProjectType(v as ProjectType)}
                items={PROJECT_TYPES.map((pt) => ({ value: pt.type, label: pt.label }))}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PROJECT_TYPES.map((pt) => (
                    <SelectItem key={pt.type} value={pt.type}>
                      {pt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel>Environment</FieldLabel>
              <SegmentedControl
                value={environment}
                onValueChange={(v) => v && setEnvironment(v as 'production' | 'staging')}
                className="w-full"
              >
                <SegmentedControlIndicator />
                <SegmentedControlItem value="production">Production</SegmentedControlItem>
                <SegmentedControlItem value="staging">Staging</SegmentedControlItem>
              </SegmentedControl>
            </Field>
          </div>

          <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <Field>
              <FieldLabel>GitHub repository</FieldLabel>
              <Input
                value={githubUrl}
                onChange={(e) => setGithubUrl(e.target.value)}
                placeholder="https://github.com/owner/repo"
                className="font-mono"
              />
            </Field>
            <Field>
              <FieldLabel>Branch</FieldLabel>
              <Input value={githubBranch} onChange={(e) => setGithubBranch(e.target.value)} className="font-mono" />
            </Field>
          </div>

          <Field>
            <FieldLabel>Gateway engine</FieldLabel>
            <SegmentedControl
              value={gatewayEngine}
              onValueChange={(v) => v && setGatewayEngine(v as GatewayEngine)}
              className="w-full"
            >
              <SegmentedControlIndicator />
              <SegmentedControlItem value="nitro">Nitro</SegmentedControlItem>
              <SegmentedControlItem value="nginx">Nginx</SegmentedControlItem>
            </SegmentedControl>
          </Field>

          {error && <p className="text-[14px] text-bad">{error}</p>}

          <div className="flex justify-end gap-2 pt-1">
            <DialogClose>Cancel</DialogClose>
            <Button type="submit" data-variant="solid" disabled={saving}>
              {saving ? 'Saving' : 'Save project'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
