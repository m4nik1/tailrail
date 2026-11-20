import React, { useRef, useState } from 'react';
import {
  Bot,
  Box,
  Check,
  Copy,
  Cpu,
  Database,
  ExternalLink,
  Flame,
  GitBranch,
  Globe,
  Play,
  Plus,
  Server,
  Shield,
  Sparkles,
  Zap,
} from 'lucide-react';
import type { CanvasEdge, GatewayEngine, Project, Service, SystemStatus } from '../../shared/types';

interface CanvasViewProps {
  project: Project;
  services: Service[];
  edges: CanvasEdge[];
  status: SystemStatus | null;
  selectedServiceId: string | null;
  onSelectService: (id: string | null) => void;
  onMoveService: (id: string, posX: number, posY: number) => void;
  onSwitchEngine: (engine: GatewayEngine) => void;
  onDeployGateway: () => void;
  onQuickDeployService: (serviceId: string) => void;
  onOpenCreate: () => void;
  busyId: string | null;
}

const CARD_W = 284;
const CARD_H = 148;
const GW_X = 56;
const GW_Y = 175;
const GW_W = 280;
const GW_H = 176;

function statusBadge(status: Service['status']) {
  switch (status) {
    case 'running':
      return { dot: 'bg-emerald-400 shadow-[0_0_8px_#34d399]', text: 'text-emerald-300', label: 'Online' };
    case 'deploying':
      return { dot: 'bg-amber-400 animate-pulse', text: 'text-amber-300', label: 'Deploying...' };
    case 'failed':
      return { dot: 'bg-rose-500', text: 'text-rose-300', label: 'Failed' };
    case 'stopped':
      return { dot: 'bg-zinc-500', text: 'text-zinc-400', label: 'Stopped' };
    default:
      return { dot: 'bg-violet-400/70', text: 'text-zinc-300', label: 'Ready to Deploy' };
  }
}

function kindIcon(kind: Service['kind']) {
  switch (kind) {
    case 'agent':
      return <Bot className="h-4 w-4 text-violet-400" />;
    case 'mcp':
      return <Cpu className="h-4 w-4 text-fuchsia-400" />;
    case 'database':
      return <Database className="h-4 w-4 text-sky-400" />;
    default:
      return <Globe className="h-4 w-4 text-emerald-400" />;
  }
}

function bezierPath(x1: number, y1: number, x2: number, y2: number) {
  const dx = Math.max(60, Math.abs(x2 - x1) * 0.45);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

export function CanvasView({
  project,
  services,
  edges,
  status,
  selectedServiceId,
  onSelectService,
  onMoveService,
  onSwitchEngine,
  onDeployGateway,
  onQuickDeployService,
  onOpenCreate,
  busyId,
}: CanvasViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<{
    id: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);
  const [livePositions, setLivePositions] = useState<Record<string, { x: number; y: number }>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const getPos = (svc: Service) => livePositions[svc.id] ?? { x: svc.posX, y: svc.posY };

  const handlePointerDown = (e: React.PointerEvent, svc: Service) => {
    if ((e.target as HTMLElement).closest('button, a')) return;
    e.stopPropagation();
    const pos = getPos(svc);
    setDragging({
      id: svc.id,
      startX: e.clientX,
      startY: e.clientY,
      origX: pos.x,
      origY: pos.y,
      moved: false,
    });
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragging) return;
    const dx = e.clientX - dragging.startX;
    const dy = e.clientY - dragging.startY;
    const moved = dragging.moved || Math.abs(dx) > 4 || Math.abs(dy) > 4;
    if (moved) {
      setDragging((d) => (d ? { ...d, moved: true } : null));
      setLivePositions((prev) => ({
        ...prev,
        [dragging.id]: {
          x: Math.max(24, Math.round(dragging.origX + dx)),
          y: Math.max(24, Math.round(dragging.origY + dy)),
        },
      }));
    }
  };

  const handlePointerUp = (e: React.PointerEvent, svc: Service) => {
    if (!dragging || dragging.id !== svc.id) return;
    if (dragging.moved) {
      const finalPos = livePositions[svc.id];
      if (finalPos) {
        onMoveService(svc.id, finalPos.x, finalPos.y);
      }
    } else {
      onSelectService(svc.id);
    }
    setDragging(null);
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const copyUrl = (id: string, text: string) => {
    navigator.clipboard.writeText(text).catch(() => {});
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const isNitro = project.gatewayEngine === 'nitro';
  const gwRoutesCount = services.filter((s) => s.exposureMode === 'gateway' && s.kind !== 'database').length;
  const tsIp = status?.tailscale.online ? status.tailscale.selfTailscaleIp : '127.0.0.1';

  // Compute canvas bounding size so scrollbars work smoothly
  const maxX = Math.max(1200, ...services.map((s) => getPos(s).x + CARD_W + 140));
  const maxY = Math.max(660, ...services.map((s) => getPos(s).y + CARD_H + 140));

  return (
    <div
      ref={containerRef}
      onClick={() => onSelectService(null)}
      className="railway-grid relative h-full w-full overflow-auto select-none"
    >
      {/* Subtle top-left helper pill */}
      <div className="pointer-events-none fixed bottom-4 left-4 z-20 flex items-center gap-2 rounded-full border border-[#2a2838] bg-[#14131c]/90 px-3.5 py-1.5 text-xs text-zinc-400 backdrop-blur">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-violet-400" />
          Drag cards to arrange
        </span>
        <span className="text-zinc-600">•</span>
        <span>Click any service to inspect logs, env &amp; MCP</span>
      </div>

      <div style={{ width: maxX, height: maxY }} className="relative">
        {/* SVG Edges Layer */}
        <svg width={maxX} height={maxY} className="pointer-events-none absolute inset-0">
          <defs>
            <marker id="arrow-violet" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#a78bfa" />
            </marker>
            <marker id="arrow-emerald" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#34d399" />
            </marker>
            <marker id="arrow-slate" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#52525b" />
            </marker>
          </defs>

          {/* Gateway -> Gateway-routed services */}
          {services
            .filter((s) => s.exposureMode === 'gateway' && s.kind !== 'database')
            .map((svc) => {
              const p = getPos(svc);
              const d = bezierPath(GW_X + GW_W, GW_Y + GW_H / 2, p.x, p.y + CARD_H / 2);
              return (
                <path
                  key={`gw-${svc.id}`}
                  d={d}
                  fill="none"
                  stroke={isNitro ? 'rgba(167, 139, 250, 0.45)' : 'rgba(52, 211, 153, 0.45)'}
                  strokeWidth={1.75}
                  markerEnd={isNitro ? 'url(#arrow-violet)' : 'url(#arrow-emerald)'}
                />
              );
            })}

          {/* Service-to-Service & Agent-Deployed-Agent edges */}
          {edges.map((edge) => {
            const src = services.find((s) => s.id === edge.sourceServiceId);
            const dst = services.find((s) => s.id === edge.targetServiceId);
            if (!src || !dst) return null;
            const p1 = getPos(src);
            const p2 = getPos(dst);
            const x1 = p1.x + CARD_W;
            const y1 = p1.y + CARD_H / 2;
            const x2 = p2.x;
            const y2 = p2.y + CARD_H / 2;
            const isDeployed = edge.relation === 'deployed_by';
            const midX = (x1 + x2) / 2;
            const midY = (y1 + y2) / 2;

            return (
              <g key={edge.id}>
                <path
                  d={bezierPath(x1, y1, x2, y2)}
                  fill="none"
                  stroke={isDeployed ? '#a78bfa' : '#52525b'}
                  strokeWidth={isDeployed ? 2 : 1.5}
                  strokeDasharray={isDeployed ? '6 4' : undefined}
                  markerEnd={isDeployed ? 'url(#arrow-violet)' : 'url(#arrow-slate)'}
                />
                {isDeployed && (
                  <g transform={`translate(${midX - 42}, ${midY - 11})`}>
                    <rect
                      width="84"
                      height="20"
                      rx="10"
                      fill="#1b1530"
                      stroke="#6d28d9"
                      strokeWidth="1"
                    />
                    <text
                      x="42"
                      y="13"
                      textAnchor="middle"
                      fill="#ddd6fe"
                      fontSize="10"
                      fontWeight="600"
                    >
                      deployed
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </svg>

        {/* Pinned Tailnet Gateway Node (Nitro or Nginx) */}
        <div
          style={{ left: GW_X, top: GW_Y, width: GW_W, minHeight: GW_H }}
          onClick={(e) => e.stopPropagation()}
          className={`railway-card absolute rounded-xl p-4 transition-colors ${
            isNitro ? 'border-violet-500/40' : 'border-emerald-500/40'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div
                className={`flex h-9 w-9 items-center justify-center rounded-lg border ${
                  isNitro
                    ? 'border-violet-500/40 bg-violet-500/15 text-violet-300'
                    : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                }`}
              >
                {isNitro ? <Flame className="h-4.5 w-4.5" /> : <Server className="h-4.5 w-4.5" />}
              </div>
              <div>
                <div className="flex items-center gap-1.5 text-sm font-semibold text-white">
                  Tailnet Gateway
                </div>
                <div className="font-mono text-[11px] text-zinc-400">
                  {tsIp}:{project.gatewayPort}
                </div>
              </div>
            </div>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                project.gatewayStatus === 'running'
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'bg-zinc-800 text-zinc-400'
              }`}
            >
              {project.gatewayStatus === 'running' ? 'Live' : 'Standby'}
            </span>
          </div>

          {/* 1-Click Nitro / Nginx Switcher right on the canvas */}
          <div className="mt-3.5 grid grid-cols-2 gap-1 rounded-lg border border-[#2a2838] bg-[#100f14] p-1">
            <button
              type="button"
              disabled={busyId === 'gateway'}
              onClick={() => onSwitchEngine('nitro')}
              className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition ${
                isNitro
                  ? 'bg-violet-600 text-white shadow'
                  : 'text-zinc-400 hover:bg-[#1b1a24] hover:text-zinc-200'
              }`}
            >
              <Zap className="h-3.5 w-3.5" />
              Nitro
            </button>
            <button
              type="button"
              disabled={busyId === 'gateway'}
              onClick={() => onSwitchEngine('nginx')}
              className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition ${
                !isNitro
                  ? 'bg-emerald-600 text-white shadow'
                  : 'text-zinc-400 hover:bg-[#1b1a24] hover:text-zinc-200'
              }`}
            >
              <Server className="h-3.5 w-3.5" />
              Nginx
            </button>
          </div>

          <div className="mt-3 flex items-center justify-between text-[11px] text-zinc-400">
            <span>{gwRoutesCount} routed service{gwRoutesCount === 1 ? '' : 's'}</span>
            <button
              type="button"
              disabled={busyId === 'gateway'}
              onClick={onDeployGateway}
              className="inline-flex items-center gap-1 rounded-md border border-[#323044] bg-[#1e1d29] px-2 py-1 text-[11px] font-medium text-zinc-200 hover:border-violet-500/50 hover:text-white disabled:opacity-50"
            >
              <Play className="h-3 w-3" />
              {busyId === 'gateway' ? 'Syncing...' : project.gatewayStatus === 'running' ? 'Reload' : 'Start'}
            </button>
          </div>
        </div>

        {/* Service & Agent Cards */}
        {services.map((svc) => {
          const pos = getPos(svc);
          const badge = statusBadge(svc.status);
          const selected = selectedServiceId === svc.id;
          const isBusy = busyId === svc.id;

          return (
            <div
              key={svc.id}
              style={{ left: pos.x, top: pos.y, width: CARD_W, minHeight: CARD_H }}
              onPointerDown={(e) => handlePointerDown(e, svc)}
              onPointerMove={handlePointerMove}
              onPointerUp={(e) => handlePointerUp(e, svc)}
              onClick={(e) => e.stopPropagation()}
              className={`railway-card absolute cursor-grab rounded-xl p-4 transition-shadow active:cursor-grabbing ${
                selected ? 'railway-card-selected' : ''
              }`}
            >
              {/* Header */}
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#2d2b3d] bg-[#111018]">
                    {kindIcon(svc.kind)}
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-zinc-100">{svc.name}</div>
                    <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                      <span className="capitalize">{svc.kind}</span>
                      <span>•</span>
                      <span className="font-mono">:{svc.internalPort}</span>
                    </div>
                  </div>
                </div>

                {svc.exposureMode === 'tailscale-sidecar' ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                    <Shield className="h-2.5 w-2.5" />
                    Sidecar
                  </span>
                ) : svc.kind !== 'database' ? (
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                      isNitro
                        ? 'border-violet-500/30 bg-violet-500/10 text-violet-300'
                        : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    }`}
                  >
                    {isNitro ? 'Nitro' : 'Nginx'}
                  </span>
                ) : (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800/70 px-1.5 py-0.5 text-[10px] text-zinc-300">
                    <Box className="h-2.5 w-2.5" />
                    TCP
                  </span>
                )}
              </div>

              {/* URL Pill */}
              {svc.publicUrl && (
                <div className="mt-3 flex items-center justify-between gap-1.5 rounded-lg border border-[#262433] bg-[#100f14] px-2.5 py-1.5">
                  <span className="truncate font-mono text-[11px] text-zinc-400">{svc.publicUrl}</span>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      title="Copy URL"
                      onClick={() => copyUrl(svc.id, svc.publicUrl)}
                      className="rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                    >
                      {copiedId === svc.id ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                    </button>
                    {svc.publicUrl.startsWith('http') && (
                      <a
                        href={svc.publicUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                      >
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>
              )}

              {/* Agent tags */}
              {svc.agentConfig && (
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  {svc.agentConfig.canDeployAgents && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[10px] font-medium text-violet-300">
                      <Sparkles className="h-2.5 w-2.5" />
                      MCP Deployer
                    </span>
                  )}
                  {svc.agentConfig.deployedByAgentName && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-zinc-700/80 bg-zinc-800/60 px-2 py-0.5 text-[10px] text-zinc-300">
                      <GitBranch className="h-2.5 w-2.5 text-violet-400" />
                      by {svc.agentConfig.deployedByAgentName}
                    </span>
                  )}
                </div>
              )}

              {/* Footer Status + Quick Action */}
              <div className="mt-3.5 flex items-center justify-between border-t border-[#242230] pt-2.5">
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${badge.dot}`} />
                  <span className={`text-xs font-medium ${badge.text}`}>{badge.label}</span>
                </div>

                {svc.status === 'idle' || svc.status === 'stopped' || svc.status === 'failed' ? (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onQuickDeployService(svc.id)}
                    className="inline-flex items-center gap-1 rounded-md bg-violet-600/90 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-violet-500 disabled:opacity-50"
                  >
                    <Play className="h-3 w-3" />
                    {isBusy ? 'Deploying...' : 'Deploy'}
                  </button>
                ) : (
                  <span className="font-mono text-[10px] text-zinc-500">
                    {svc.containerId ? svc.containerId : 'active'}
                  </span>
                )}
              </div>
            </div>
          );
        })}

        {/* Floating Railway-style "+ Add" empty-space helper */}
        {services.length === 0 && (
          <div className="absolute left-[420px] top-[200px]">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenCreate();
              }}
              className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-[#343147] bg-[#15141d]/80 px-10 py-8 text-zinc-400 hover:border-violet-500/60 hover:text-zinc-200"
            >
              <Plus className="h-6 w-6 text-violet-400" />
              <span className="text-sm font-medium">Deploy your first App or Agent</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
