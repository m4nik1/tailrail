import React, { useState } from 'react';
import { Bot, Box, Check, Copy, Cpu, Database, Globe, Layers, Server, X } from 'lucide-react';
import { toast } from '@ui-sdk/react/toast';
import { Button } from '@ui-sdk/react/button';
import { Radio, RadioIndicator } from '@ui-sdk/react/radio';
import type {
  ExposureMode,
  GatewayEngine,
  GatewayRoute,
  Project,
  ProjectType,
  Service,
  ServiceKind,
  ServiceStatus,
} from '../../shared/types';

export interface ProjectTypeMeta {
  type: ProjectType;
  label: string;
  shortLabel: string;
  summary: string;
  defaultPort: number;
  defaultKind: 'app' | 'agent' | 'mcp';
  dockerHint: string;
}

export const PROJECT_TYPES: ProjectTypeMeta[] = [
  {
    type: 'web-app',
    label: 'Web app',
    shortLabel: 'Web app',
    summary: 'A frontend or full-stack app, built from its repo and served through the gateway.',
    defaultPort: 3000,
    defaultKind: 'app',
    dockerHint: 'Detects Node.js, pnpm, Vite or Next.js and writes a Dockerfile if the repo has none.',
  },
  {
    type: 'api-service',
    label: 'API service',
    shortLabel: 'API',
    summary: 'An HTTP or RPC backend in its own container.',
    defaultPort: 8000,
    defaultKind: 'app',
    dockerHint: 'Builds Node.js, Python (FastAPI or Flask), Go, or uses the repo’s Dockerfile.',
  },
  {
    type: 'ai-agent',
    label: 'AI agent',
    shortLabel: 'Agent',
    summary: 'An agent that can call TailRail over MCP to deploy services of its own.',
    defaultPort: 3000,
    defaultKind: 'agent',
    dockerHint: 'Injects TAILRAIL_MCP_URL and records which agent deployed which on the map.',
  },
  {
    type: 'mcp-server',
    label: 'MCP server',
    shortLabel: 'MCP',
    summary: 'A tool server your agents reach privately across the tailnet.',
    defaultPort: 3000,
    defaultKind: 'mcp',
    dockerHint: 'Puts your /mcp endpoint behind the gateway, never on the public internet.',
  },
  {
    type: 'static-site',
    label: 'Static site',
    shortLabel: 'Static',
    summary: 'Built HTML or an SPA, served from a small Nginx container.',
    defaultPort: 80,
    defaultKind: 'app',
    dockerHint: 'Wraps index.html or your dist folder in nginx:alpine.',
  },
  {
    type: 'custom-docker',
    label: 'Any Dockerfile',
    shortLabel: 'Docker',
    summary: 'Any repo with a Dockerfile, or a prebuilt image from a registry.',
    defaultPort: 8080,
    defaultKind: 'app',
    dockerHint: 'Uses the repo’s Dockerfile or pulls the image directly.',
  },
];

export function getProjectTypeMeta(type?: ProjectType): ProjectTypeMeta {
  return PROJECT_TYPES.find((item) => item.type === type) ?? PROJECT_TYPES[0];
}

export function ProjectTypeIcon({ type, className = 'h-4 w-4' }: { type?: ProjectType; className?: string }) {
  switch (type) {
    case 'api-service':
      return <Server className={className} aria-hidden="true" />;
    case 'ai-agent':
      return <Bot className={className} aria-hidden="true" />;
    case 'mcp-server':
      return <Cpu className={className} aria-hidden="true" />;
    case 'static-site':
      return <Layers className={className} aria-hidden="true" />;
    case 'custom-docker':
      return <Box className={className} aria-hidden="true" />;
    default:
      return <Globe className={className} aria-hidden="true" />;
  }
}

export function KindIcon({ kind, className = 'h-4 w-4' }: { kind: ServiceKind; className?: string }) {
  switch (kind) {
    case 'agent':
      return <Bot className={className} aria-hidden="true" />;
    case 'mcp':
      return <Cpu className={className} aria-hidden="true" />;
    case 'database':
      return <Database className={className} aria-hidden="true" />;
    default:
      return <Globe className={className} aria-hidden="true" />;
  }
}

export const KIND_LABEL: Record<ServiceKind, string> = {
  app: 'App',
  agent: 'Agent',
  mcp: 'MCP server',
  database: 'Database',
  gateway: 'Gateway',
};

export const STATUS_LABEL: Record<ServiceStatus, string> = {
  running: 'Running',
  deploying: 'Deploying',
  failed: 'Failed',
  stopped: 'Stopped',
  idle: 'Not deployed',
};

export const STATUS_TEXT: Record<ServiceStatus, string> = {
  running: 'text-ok',
  deploying: 'text-warn',
  failed: 'text-bad',
  stopped: 'text-ink-3',
  idle: 'text-ink-3',
};

export function Lamp({ status }: { status: ServiceStatus }) {
  return <span className="lamp" data-status={status} aria-hidden="true" />;
}

export function StatusText({
  status,
  className = '',
  style,
}: {
  status: ServiceStatus;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <span className={`inline-flex items-center gap-2 font-medium ${STATUS_TEXT[status]} ${className}`} style={style}>
      <Lamp status={status} />
      {STATUS_LABEL[status]}
    </span>
  );
}

export const engineName = (engine: GatewayEngine) => (engine === 'nginx' ? 'Nginx' : 'Nitro');
export const engineVar = (engine: GatewayEngine) => (engine === 'nginx' ? 'var(--color-nginx)' : 'var(--color-nitro)');

/** A route bullet: the coloured pill a transit map uses to name a line. */
export function LineBullet({
  color,
  children,
  hollow = false,
  className = '',
}: {
  color: string;
  children: React.ReactNode;
  hollow?: boolean;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex h-5 shrink-0 items-center rounded-md px-1.5 text-[12px] leading-none font-medium ${className}`}
      style={
        hollow
          ? { boxShadow: 'inset 0 0 0 1px var(--color-rule)', color: 'var(--color-ink-2)' }
          : { background: `color-mix(in oklab, ${color} 12%, transparent)`, color: `color-mix(in oklab, ${color} 68%, var(--color-ink))` }
      }
    >
      {children}
    </span>
  );
}

async function writeClipboard(text: string): Promise<boolean> {
  if (window.isSecureContext && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fall through to the legacy path */
    }
  }
  // Plain-HTTP tailnet addresses have no Clipboard API, so copy through a hidden textarea.
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

export type RouteState = 'live' | 'service' | 'gateway' | 'reload';

export const ROUTE_STATE_LABEL: Record<RouteState, string> = {
  live: 'Live',
  service: 'Service not running',
  gateway: 'Gateway stopped',
  reload: 'Reload the gateway to add it',
};

type RouteService = Pick<Service, 'id' | 'status' | 'kind' | 'publicUrl'> & {
  exposureMode?: ExposureMode;
};

type RouteProject = Pick<Project, 'gatewayStatus' | 'gatewayPort' | 'appliedGatewayRoutes'>;

export function isSidecarService(
  svc: Pick<RouteService, 'exposureMode' | 'publicUrl'>,
  project: Pick<RouteProject, 'gatewayPort'>,
): boolean {
  if (svc.exposureMode) return svc.exposureMode === 'tailscale-sidecar';
  return svc.publicUrl.startsWith('https://') && !svc.publicUrl.includes(`:${project.gatewayPort}/`);
}

export function isGatewayRouted(
  svc: Pick<RouteService, 'kind' | 'exposureMode' | 'publicUrl'>,
  project: Pick<RouteProject, 'gatewayPort'>,
): boolean {
  return svc.kind !== 'database' && svc.kind !== 'gateway' && !isSidecarService(svc, project);
}

export function appliedRouteFor(
  svc: Pick<RouteService, 'id'>,
  project: Pick<RouteProject, 'appliedGatewayRoutes'>,
): GatewayRoute | undefined {
  return (project.appliedGatewayRoutes ?? []).find((r) => r.serviceId === svc.id);
}

export function routeState(svc: RouteService, project: RouteProject): RouteState {
  if (!isGatewayRouted(svc, project)) {
    return svc.status === 'running' ? 'live' : 'service';
  }
  if (project.gatewayStatus !== 'running') return 'gateway';
  if (svc.status !== 'running') return 'service';
  return appliedRouteFor(svc, project) ? 'live' : 'reload';
}

export function isReachable(svc: RouteService, project: RouteProject): boolean {
  return routeState(svc, project) === 'live';
}

export function livePublicUrl(svc: RouteService, project: RouteProject): string | null {
  if (routeState(svc, project) !== 'live') return null;
  if (isGatewayRouted(svc, project)) {
    return appliedRouteFor(svc, project)?.publicUrl ?? null;
  }
  return svc.publicUrl || null;
}

export function useCopy() {
  const [state, setState] = useState<{ key: string; ok: boolean } | null>(null);
  const copy = async (key: string, text: string) => {
    const ok = await writeClipboard(text);
    setState({ key, ok });
    if (!ok) toast.error('Copy is blocked in this browser. Select the text and copy it by hand.');
    setTimeout(() => setState((cur) => (cur?.key === key ? null : cur)), 1800);
  };
  return { state, copy };
}

export function CopyButton({
  text,
  label,
  size = 'sm',
  className = '',
}: {
  text: string;
  label: string;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const { state, copy } = useCopy();
  const copied = state?.ok === true;
  const failed = state?.ok === false;
  return (
    <Button
      data-variant="ghost"
      data-size={size === 'sm' ? 'sm' : undefined}
      aria-label={copied ? 'Copied' : failed ? 'Copy failed' : label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        void copy('x', text);
      }}
      className={className}
    >
      {copied ? (
        <Check className="text-ok" aria-hidden="true" />
      ) : failed ? (
        <X className="text-bad" aria-hidden="true" />
      ) : (
        <Copy aria-hidden="true" />
      )}
    </Button>
  );
}

export function PageHead({
  title,
  children,
  actions,
}: {
  title: React.ReactNode;
  children?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0 max-w-[68ch]">
        <h1 className="font-display text-[1.875rem] leading-[1.1] font-semibold tracking-[-0.025em] text-ink sm:text-[2.25rem]">
          {title}
        </h1>
        {children && <div className="mt-2 text-[15px] leading-relaxed text-ink-2">{children}</div>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function SectionHead({ title, children }: { title: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <h2 className="font-display text-[1.125rem] leading-tight font-semibold text-ink">{title}</h2>
      {children}
    </div>
  );
}

export function Callout({
  tone,
  title,
  children,
}: {
  tone: 'bad' | 'ok' | 'info';
  title?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const color = tone === 'bad' ? 'var(--color-bad)' : tone === 'ok' ? 'var(--color-ok)' : 'var(--color-sidecar)';
  return (
    <div
      role={tone === 'bad' ? 'alert' : undefined}
      className="rounded-md border px-3.5 py-3 text-[14px]"
      style={{
        borderColor: `color-mix(in oklab, ${color} 45%, var(--color-rule))`,
        background: `color-mix(in oklab, ${color} 8%, var(--color-sheet))`,
      }}
    >
      {title && (
        <div className="font-semibold" style={{ color: `color-mix(in oklab, ${color} 75%, var(--color-ink))` }}>
          {title}
        </div>
      )}
      {children && <div className="mt-0.5 text-ink-2">{children}</div>}
    </div>
  );
}

export function ChoiceCard({
  value,
  selected,
  color,
  icon,
  title,
  detail,
}: {
  value: string;
  selected: boolean;
  color: string;
  icon?: React.ReactNode;
  title: React.ReactNode;
  detail?: React.ReactNode;
}) {
  return (
    <label
      className="flex min-w-0 cursor-pointer items-start gap-3 rounded-md border bg-field p-3 transition-colors"
      style={{
        borderColor: selected ? color : 'var(--color-rule)',
        boxShadow: selected ? `inset 0 0 0 1px ${color}` : undefined,
      }}
    >
      <Radio value={value} className="mt-0.5">
        <RadioIndicator />
      </Radio>
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 font-semibold text-ink">
          {icon}
          {title}
        </span>
        {detail && <span className="mt-0.5 block font-mono text-[13px] text-ink-3 [overflow-wrap:anywhere]">{detail}</span>}
      </span>
    </label>
  );
}
