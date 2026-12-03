import React, { useEffect, useState } from 'react';
import { Play, RotateCw } from 'lucide-react';
import { Button } from '@ui-sdk/react/button';
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import { api } from '../api';
import type { GatewayEngine, GeneratedGatewayBundle, Project, Service, SystemStatus } from '../../shared/types';
import {
  appliedRouteFor,
  CopyButton,
  engineName,
  engineVar,
  isGatewayRouted,
  KIND_LABEL,
  LineBullet,
  PageHead,
  ROUTE_STATE_LABEL,
  routeState,
  SectionHead,
  StatusText,
  type RouteState,
} from './ui';

interface GatewayViewProps {
  project: Project;
  services: Service[];
  gatewayBundle: GeneratedGatewayBundle | null;
  status: SystemStatus | null;
  onSwitchEngine: (engine: GatewayEngine) => Promise<void>;
  onDeployGateway: () => Promise<void>;
  busy: boolean;
}

const UPSTREAM_FALLBACK: Record<Exclude<RouteState, 'live'>, string> = {
  reload: 'Set on reload',
  gateway: 'Set when the gateway starts',
  service: 'Set when it starts',
};

function RouteDot({ on, color }: { on: boolean; color: string }) {
  return (
    <span
      aria-hidden="true"
      className="h-3 w-3 shrink-0 rounded-full"
      style={{ background: on ? color : 'var(--color-sheet)', boxShadow: `inset 0 0 0 3px ${color}`, opacity: on ? 1 : 0.6 }}
    />
  );
}

const ENGINES: Array<{ key: GatewayEngine; tagline: string; points: React.ReactNode[] }> = [
  {
    key: 'nitro',
    tagline: 'Pick it when agents need to find and trace each other.',
    points: [
      <>Adds agent lineage and timing headers to every request</>,
      <>
        Publishes a route list at <code>/_tailrail/routes</code>
      </>,
    ],
  },
  {
    key: 'nginx',
    tagline: 'Pick it for long-lived streams and the smallest footprint.',
    points: [
      <>Keeps MCP and SSE streams open for up to an hour</>,
      <>
        Runs in about 5 MB of memory on <code>nginx:alpine</code>
      </>,
    ],
  },
];

function shortAddress(url: string, gatewayPort: number): string {
  const bare = url.replace(/^https?:\/\//, '');
  const marker = `:${gatewayPort}/`;
  const at = bare.indexOf(marker);
  return at >= 0 ? bare.slice(at + marker.length - 1) : bare;
}

export function GatewayView({ project, services, gatewayBundle, status, onSwitchEngine, onDeployGateway, busy }: GatewayViewProps) {
  const [previewEngine, setPreviewEngine] = useState<GatewayEngine>(project.gatewayEngine);
  const [previewCache, setPreviewCache] = useState<Record<string, GeneratedGatewayBundle>>(() =>
    gatewayBundle ? { [`${gatewayBundle.projectId}:${gatewayBundle.engine}`]: gatewayBundle } : {},
  );
  const [previewState, setPreviewState] = useState<'loading' | 'ready' | 'error'>('ready');
  const [retry, setRetry] = useState(0);
  const [selectedFile, setSelectedFile] = useState('');

  useEffect(() => {
    setPreviewEngine(project.gatewayEngine);
  }, [project.id, project.gatewayEngine]);

  const cacheKey = `${project.id}:${previewEngine}`;

  useEffect(() => {
    let cancelled = false;
    setPreviewState('loading');
    api
      .previewGateway(project.id, previewEngine)
      .then((bundle) => {
        if (cancelled) return;
        setPreviewCache((prev) => ({ ...prev, [`${project.id}:${previewEngine}`]: bundle }));
        setPreviewState('ready');
        const files = Object.keys(bundle.files);
        setSelectedFile((prev) => (files.includes(prev) ? prev : bundle.entryFile || files[0] || ''));
      })
      .catch(() => {
        if (!cancelled) setPreviewState('error');
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, previewEngine, project.updatedAt, retry]);

  const shown = previewCache[cacheKey] ?? null;
  const fileNames = shown ? Object.keys(shown.files) : [];
  const activeFileName = fileNames.includes(selectedFile) ? selectedFile : shown?.entryFile || fileNames[0] || '';
  const live = project.gatewayStatus === 'running';
  const host = status?.tailscale.online ? status.tailscale.selfTailscaleIp : '127.0.0.1';
  const routes = services
    .filter((svc) => isGatewayRouted(svc, project))
    .map((svc) => {
      const r = appliedRouteFor(svc, project);
      const state = routeState(svc, project);
      const url = r?.publicUrl ?? svc.publicUrl;
      return {
        id: svc.id,
        name: svc.name,
        kind: svc.kind,
        upstream: r?.upstream ?? null,
        address: url.replace(/^https?:\/\//, ''),
        path: shortAddress(url, project.gatewayPort),
        href: url,
        state,
      };
    });
  const liveCount = routes.filter((r) => r.state === 'live').length;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[72rem] px-4 pt-8 pb-16 sm:px-8 sm:pt-12">
        <PageHead
          title="Gateway"
          actions={
            <>
              <StatusText status={live ? 'running' : 'stopped'} className="mr-2" />
              <Button data-variant="solid" disabled={busy} onClick={() => void onDeployGateway()}>
                {live ? <RotateCw aria-hidden="true" /> : <Play aria-hidden="true" />}
                {busy ? 'Applying' : live ? `Reload ${engineName(project.gatewayEngine)}` : `Start ${engineName(project.gatewayEngine)}`}
              </Button>
            </>
          }
        >
          <p>
            One proxy at <span className="font-mono text-[14px] text-ink">{host}:{project.gatewayPort}</span> sends HTTP
            traffic to each running service in {project.name}. Databases and services with their own tailnet address skip
            it.
          </p>
        </PageHead>

        <section className="mt-10">
          <SectionHead title="Routes">
            {routes.length > 0 && (
              <span className="text-ink-3">
                {liveCount} of {routes.length} live
              </span>
            )}
          </SectionHead>
          {routes.length === 0 ? (
            <p className="mt-3 text-ink-2">
              No routes yet. Add a service that’s reached through the gateway and it gets a route here.
            </p>
          ) : (
            <>
            <ul className="mt-3 divide-y divide-rule rounded-xl border border-rule bg-sheet lg:hidden" aria-label="Routes">
              {routes.map((r) => {
                const on = r.state === 'live';
                return (
                  <li key={r.id} className="flex flex-col gap-1 px-4 py-3 text-[14px]">
                    <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <RouteDot on={on} color={engineVar(project.gatewayEngine)} />
                      <span className="font-semibold text-ink [overflow-wrap:anywhere]">{r.name}</span>
                      <span className="text-ink-3">{KIND_LABEL[r.kind]}</span>
                    </span>
                    <span className={`pl-[1.375rem] font-medium ${on ? 'text-ok' : 'text-ink-2'}`}>{ROUTE_STATE_LABEL[r.state]}</span>
                    {on ? (
                      <a href={r.href} target="_blank" rel="noreferrer" className="pl-[1.375rem] font-mono text-[13px] [overflow-wrap:anywhere]">
                        {r.path}
                      </a>
                    ) : (
                      <span className="pl-[1.375rem] font-mono text-[13px] text-ink-3 [overflow-wrap:anywhere]">{r.path}</span>
                    )}
                  </li>
                );
              })}
            </ul>
            <div className="mt-3 hidden overflow-x-auto rounded-xl border border-rule bg-sheet lg:block">
              <table className="w-full min-w-[44rem] text-left text-[14px]">
                <thead className="border-b border-rule text-ink-3">
                  <tr>
                    <th scope="col" className="px-4 py-2.5 font-semibold">Service</th>
                    <th scope="col" className="px-4 py-2.5 font-semibold">Address on your tailnet</th>
                    <th scope="col" className="px-4 py-2.5 font-semibold">Upstream</th>
                    <th scope="col" className="px-4 py-2.5 font-semibold">State</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rule">
                  {routes.map((r) => {
                    const on = r.state === 'live';
                    return (
                      <tr key={r.id}>
                        <td className="px-4 py-3">
                          <span className="flex items-center gap-2.5">
                            <RouteDot on={on} color={engineVar(project.gatewayEngine)} />
                            <span className="font-semibold text-ink">{r.name}</span>
                            <span className="text-ink-3">{KIND_LABEL[r.kind]}</span>
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          {on ? (
                            <a href={r.href} target="_blank" rel="noreferrer" className="font-mono text-[13px]">
                              {r.address}
                            </a>
                          ) : (
                            <span className="font-mono text-[13px] text-ink-3">{r.address}</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {r.upstream ? (
                            <span className="font-mono text-[13px] text-ink-2">{r.upstream}</span>
                          ) : (
                            <span className="text-[13px] text-ink-3">
                              {r.state === 'live' ? 'Set when it starts' : UPSTREAM_FALLBACK[r.state]}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <span className={`font-medium ${on ? 'text-ok' : 'text-ink-2'}`}>{ROUTE_STATE_LABEL[r.state]}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            </>
          )}
        </section>

        <section className="mt-12">
          <SectionHead title="Engine" />
          <div className="mt-3 grid gap-4 md:grid-cols-2">
            {ENGINES.map((eng) => {
              const active = project.gatewayEngine === eng.key;
              const color = engineVar(eng.key);
              return (
                <section
                  key={eng.key}
                  aria-label={engineName(eng.key)}
                  className="flex flex-col rounded-xl border bg-sheet p-5 md:row-span-2 md:grid md:grid-rows-subgrid md:gap-y-0"
                  style={{ borderColor: active ? color : 'var(--color-rule)', boxShadow: active ? `0 0 0 1px ${color}` : undefined }}
                >
                  <div className="pb-4">
                    <div className="flex items-center justify-between gap-3">
                      <h3 className="font-display text-[1rem] leading-tight font-semibold text-ink">{engineName(eng.key)}</h3>
                      {active && <LineBullet color={color}>In use</LineBullet>}
                    </div>
                    <p className="mt-1 text-ink-2">{eng.tagline}</p>
                    <ul className="mt-3 flex flex-col gap-1.5 text-[14px] text-ink-2">
                      {eng.points.map((pt, i) => (
                        <li key={i} className="flex gap-2.5">
                          <span
                            aria-hidden="true"
                            className="mt-[0.45em] h-2 w-2 shrink-0 rounded-full"
                            style={{ boxShadow: `inset 0 0 0 2px ${color}` }}
                          />
                          <span>{pt}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  {active ? (
                    <div className="mt-auto flex flex-wrap items-center border-t border-rule pt-4 md:mt-0">
                      <span className="text-[13px] text-ink-3">
                        {live ? `Serving on port ${project.gatewayPort}.` : `Serves on port ${project.gatewayPort} once started.`}
                      </span>
                    </div>
                  ) : (
                    <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-rule pt-4 md:mt-0">
                      <Button disabled={busy} onClick={() => void onSwitchEngine(eng.key)}>
                        Switch to {engineName(eng.key)}
                      </Button>
                      <span className="text-[13px] text-ink-3">Rewrites every route and restarts the proxy.</span>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </section>

        <section className="mt-12">
          <SectionHead title="Preview config">
            <SegmentedControl
              aria-label="Preview config for"
              value={previewEngine}
              onValueChange={(v) => v && setPreviewEngine(v as GatewayEngine)}
            >
              <SegmentedControlIndicator />
              <SegmentedControlItem value="nitro">Nitro</SegmentedControlItem>
              <SegmentedControlItem value="nginx">Nginx</SegmentedControlItem>
            </SegmentedControl>
          </SectionHead>

          {previewState === 'error' && !shown ? (
            <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-rule bg-sheet p-4">
              <p className="text-ink-2">Couldn’t generate the {engineName(previewEngine)} config.</p>
              <Button data-size="sm" onClick={() => setRetry((n) => n + 1)}>
                Try again
              </Button>
            </div>
          ) : !shown || !activeFileName ? (
            <p className="mt-3 text-ink-3" aria-live="polite">
              Generating the {engineName(previewEngine)} config
            </p>
          ) : (
            <>
            {previewState === 'error' && (
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-[14px]" role="status">
                <span className="text-ink-2">Couldn’t refresh the config, so this is the last version generated.</span>
                <Button data-size="sm" onClick={() => setRetry((n) => n + 1)}>
                  Try again
                </Button>
              </div>
            )}
            <div className="mt-3 overflow-hidden rounded-xl border border-rule bg-sheet">
              <div className="flex items-center gap-2 border-b border-rule p-2">
                <Select
                  value={activeFileName}
                  onValueChange={(v) => v && setSelectedFile(v)}
                  items={fileNames.map((f) => ({ value: f, label: f }))}
                >
                  <SelectTrigger
                    aria-label={`${engineName(previewEngine)} config file`}
                    className="min-w-0 flex-1 justify-between font-mono text-[13px] sm:max-w-sm"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {fileNames.map((f) => (
                      <SelectItem key={f} value={f} className="font-mono text-[13px]">
                        {f}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <span className="hidden text-[13px] text-ink-3 sm:inline">
                  {fileNames.length} {fileNames.length === 1 ? 'file' : 'files'}
                </span>
                <CopyButton
                  text={shown.files[activeFileName]}
                  label={`Copy ${activeFileName}`}
                  size="md"
                  className="ml-auto"
                />
              </div>
              <pre className="max-h-[28rem] overflow-auto bg-well p-4 font-mono text-[13px] leading-relaxed text-ink-2">
                {shown.files[activeFileName]}
              </pre>
            </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
