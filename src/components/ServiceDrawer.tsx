import React, { useEffect, useRef, useState } from 'react';
import { Bot, Eye, EyeOff, Play, Plus, RefreshCw, RotateCcw, RotateCw, Shield, Square, Trash2, X } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@ui-sdk/react/alert-dialog';
import { Button } from '@ui-sdk/react/button';
import { Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerTitle } from '@ui-sdk/react/drawer';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { RadioGroup } from '@ui-sdk/react/radio';
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { Tabs, TabsList, TabsPanel, TabsTab } from '@ui-sdk/react/tabs';
import {
  Timeline,
  TimelineConnector,
  TimelineDescription,
  TimelineItem,
  TimelineMarker,
  TimelineTime,
  TimelineTitle,
} from '@ui-sdk/react/timeline';
import { api } from '../api';
import type { Deployment, ExposureMode, Project, Service } from '../../shared/types';
import {
  Callout,
  ChoiceCard,
  CopyButton,
  engineName,
  engineVar,
  isGatewayRouted,
  KIND_LABEL,
  KindIcon,
  LineBullet,
  livePublicUrl,
  ROUTE_STATE_LABEL,
  routeState,
  StatusText,
} from './ui';

interface ServiceDrawerProps {
  project: Project;
  service: Service | null;
  gatewayBusy?: boolean;
  onClose: () => void;
  onRefresh: () => void;
  onDeployGateway: () => Promise<void>;
  onSpawnChildAgent: (parentAgentName: string) => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

export function ServiceDrawer({ service, ...rest }: ServiceDrawerProps) {
  const lastService = useRef<Service | null>(service);
  if (service) lastService.current = service;
  const shown = service ?? lastService.current;

  return (
    <Drawer
      side="right"
      modal={false}
      open={!!service}
      onOpenChange={(open) => {
        if (!open) rest.onClose();
      }}
    >
      <DrawerContent
        initialFocus="content"
        className="w-[min(36rem,100vw)] max-w-[100vw] overflow-x-hidden shadow-[var(--ui-shadow)]"
      >
        {shown && <DrawerBody key={shown.id} service={shown} {...rest} />}
      </DrawerContent>
    </Drawer>
  );
}

type TabKey = 'deployments' | 'logs' | 'variables' | 'networking' | 'agent';

function formatTime(iso: string) {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function DrawerBody({
  project,
  service,
  gatewayBusy = false,
  onRefresh,
  onDeployGateway,
  onSpawnChildAgent,
  onToast,
}: Omit<ServiceDrawerProps, 'service'> & { service: Service }) {
  const envIdRef = useRef(0);
  const nextEnvId = () => `env-${++envIdRef.current}`;

  const [tab, setTab] = useState<TabKey>('deployments');
  const [deployments, setDeployments] = useState<Deployment[]>([]);
  const [logs, setLogs] = useState({ containerLogs: '', deploymentLogs: '' });
  const [logMode, setLogMode] = useState<'container' | 'build'>('container');
  const [sidecarFiles, setSidecarFiles] = useState<{ composeYaml: string; serveJson: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [envPairs, setEnvPairs] = useState<Array<{ id: string; key: string; value: string }>>([]);
  const [showSecrets, setShowSecrets] = useState(false);

  const [exposureMode, setExposureMode] = useState<ExposureMode>(service.exposureMode);
  const [tsHostname, setTsHostname] = useState(service.tailscaleHostname || service.slug);
  const [internalPort, setInternalPort] = useState(String(service.internalPort));

  const [agentRole, setAgentRole] = useState(service.agentConfig?.role || '');
  const [canDeployAgents, setCanDeployAgents] = useState(service.agentConfig?.canDeployAgents ?? false);

  const isAgent = service.kind === 'agent' || service.kind === 'mcp' || !!service.agentConfig;
  const line =
    service.exposureMode === 'tailscale-sidecar'
      ? 'var(--color-sidecar)'
      : service.kind === 'database'
        ? 'var(--color-ink-3)'
        : engineVar(project.gatewayEngine);

  const loadDetails = async () => {
    try {
      const res = await api.getServiceDetails(service.id);
      setDeployments(res.deployments);
      setLogs(res.logs);
      setSidecarFiles(res.sidecarFiles);
    } catch {
      // transient; the next refresh tries again
    }
  };

  useEffect(() => {
    setEnvPairs(Object.entries(service.env || {}).map(([key, value]) => ({ id: nextEnvId(), key, value })));
    setExposureMode(service.exposureMode);
    setTsHostname(service.tailscaleHostname || service.slug);
    setInternalPort(String(service.internalPort));
    setAgentRole(service.agentConfig?.role || '');
    setCanDeployAgents(service.agentConfig?.canDeployAgents ?? false);
    void loadDetails();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [service.id, service.updatedAt]);

  const handleAction = async (action: 'start' | 'stop' | 'restart' | 'redeploy' | 'delete') => {
    setBusy(action);
    try {
      const res = await api.serviceAction(service.id, action);
      onToast(res.message, res.ok ? 'ok' : 'err');
      if (action !== 'delete') await loadDetails();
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
      for (const p of envPairs) if (p.key.trim()) envObj[p.key.trim()] = p.value;
      await api.updateService(service.id, { env: envObj });
      if (redeploy) await api.serviceAction(service.id, 'redeploy');
      onToast(redeploy ? 'Variables saved, redeploying' : 'Variables saved');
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
      onToast('Networking saved');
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
      onToast('Agent settings saved');
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setBusy(null);
    }
  };

  const running = service.status === 'running';

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <DrawerTitle className="truncate">{service.name}</DrawerTitle>
            {service.exposureMode === 'tailscale-sidecar' ? (
              <LineBullet color="var(--color-sidecar)">Sidecar</LineBullet>
            ) : service.kind === 'database' ? (
              <LineBullet color="var(--color-ink-3)" hollow>
                Direct TCP
              </LineBullet>
            ) : (
              <LineBullet color={line}>{engineName(project.gatewayEngine)}</LineBullet>
            )}
          </div>
          <DrawerDescription className="mt-1 flex items-center gap-1.5 text-[13px]">
            <KindIcon kind={service.kind} className="h-3.5 w-3.5" />
            <span>
                {KIND_LABEL[service.kind]} on <span className="font-mono">:{service.internalPort}</span>
              </span>
          </DrawerDescription>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <AlertDialog>
            <AlertDialogTrigger data-variant="ghost" aria-label={`Remove ${service.name}`} disabled={!!busy} className="text-ink-3 hover:text-bad">
              <Trash2 aria-hidden="true" />
            </AlertDialogTrigger>
            <AlertDialogBackdrop />
            <AlertDialogContent className="w-[min(26rem,calc(100vw-2rem))]">
              <div className="flex flex-col gap-2">
                <AlertDialogTitle>Remove {service.name}?</AlertDialogTitle>
                <AlertDialogDescription>
                  Stops its container, removes it from the gateway and deletes its deployment history.
                </AlertDialogDescription>
              </div>
              <div className="flex justify-end gap-2">
                <AlertDialogClose>Keep service</AlertDialogClose>
                <AlertDialogClose
                  value="confirm"
                  data-variant="destructive"
                  data-agent-confirm="Removes the service and its container"
                  onClick={() => void handleAction('delete')}
                >
                  Remove service
                </AlertDialogClose>
              </div>
            </AlertDialogContent>
          </AlertDialog>
          <DrawerClose aria-label="Close" data-variant="ghost">
            <X aria-hidden="true" />
          </DrawerClose>
        </div>
      </div>

      {(() => {
        const liveUrl = livePublicUrl(service, project);
        const displayUrl = liveUrl ?? service.publicUrl;
        if (!displayUrl) return null;
        const gatewayRouted = isGatewayRouted(service, project);
        const state = routeState(service, project);
        const notLiveGateway = gatewayRouted && state !== 'live';
        const showGatewayAction = notLiveGateway && (state === 'gateway' || state === 'reload');
        return (
          <div className="mx-5">
            {notLiveGateway && <div className="mb-1 text-[12px] text-ink-3">Planned address</div>}
            <div className="flex items-center gap-1 rounded-md border border-rule bg-well py-0.5 pr-0.5 pl-3">
              {liveUrl && liveUrl.startsWith('http') ? (
                <a
                  href={liveUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="min-w-0 flex-1 truncate font-mono text-[13px]"
                >
                  {liveUrl}
                </a>
              ) : (
                <span className={`min-w-0 flex-1 truncate font-mono text-[13px] ${notLiveGateway ? 'text-ink-3' : ''}`}>
                  {displayUrl}
                </span>
              )}
              <CopyButton text={displayUrl} label="Copy address" />
            </div>
            {notLiveGateway && (
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] text-ink-3">{ROUTE_STATE_LABEL[state]}</span>
                {showGatewayAction && (
                  <Button
                    data-size="sm"
                    disabled={!!busy || gatewayBusy}
                    onClick={() => void onDeployGateway()}
                  >
                    {state === 'gateway' ? <Play aria-hidden="true" /> : <RotateCw aria-hidden="true" />}
                    {gatewayBusy ? 'Applying' : state === 'gateway' ? 'Start gateway' : 'Reload gateway'}
                  </Button>
                )}
              </div>
            )}
          </div>
        );
      })()}

      <div className="flex flex-wrap items-center gap-2 px-5 pt-3 pb-4">
        <StatusText status={service.status} className="mr-2 text-[14px]" />
        <Button data-variant="solid" data-size="sm" disabled={!!busy} onClick={() => void handleAction('redeploy')}>
          <Play aria-hidden="true" />
          {busy === 'redeploy' ? 'Deploying' : running ? 'Redeploy' : 'Deploy'}
        </Button>
        {running && (
          <>
            <Button data-size="sm" disabled={!!busy} onClick={() => void handleAction('restart')}>
              <RotateCcw aria-hidden="true" />
              Restart
            </Button>
            <Button data-size="sm" disabled={!!busy} onClick={() => void handleAction('stop')}>
              <Square aria-hidden="true" />
              Stop
            </Button>
          </>
        )}
      </div>

      <Tabs value={tab} onValueChange={(v) => v && setTab(v as TabKey)} className="min-h-0 min-w-0 flex-1">
        <TabsList aria-label="Service details" className="drawer-tabs scroll-x max-w-full shrink-0 px-3">
          <TabsTab value="deployments">Deploys</TabsTab>
          <TabsTab value="logs">Logs</TabsTab>
          <TabsTab value="variables">Variables</TabsTab>
          <TabsTab value="networking">Network</TabsTab>
          {isAgent && <TabsTab value="agent">Agent</TabsTab>}
        </TabsList>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5" data-drawer-no-drag>
          {service.lastError && (
            <div className="mb-5">
              <Callout tone="bad" title="Last deploy failed">
                <span className="font-mono text-[13px] break-words">{service.lastError}</span>
              </Callout>
            </div>
          )}

          <TabsPanel value="deployments">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-[14px]">
              <div className="min-w-0">
                <dt className="text-ink-3">Source</dt>
                <dd className="truncate font-mono text-[13px] text-ink" title={service.sourceRef}>
                  {service.sourceRef || service.sourceType}
                </dd>
              </div>
              <div>
                <dt className="text-ink-3">Route</dt>
                <dd className="text-ink">
                  {service.exposureMode === 'tailscale-sidecar'
                    ? 'Own tailnet address'
                    : service.kind === 'database'
                      ? 'Direct TCP on the host'
                      : `${engineName(project.gatewayEngine)} gateway`}
                </dd>
              </div>
              <div>
                <dt className="text-ink-3">Container</dt>
                <dd className="text-ink">
                  {service.containerId ? (
                    <span className="font-mono text-[13px]">{service.containerId.slice(0, 12)}</span>
                  ) : (
                    'Not started'
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-ink-3">Ports</dt>
                <dd className="text-ink">
                  {service.hostPort ? (
                    <>
                      Host <span className="font-mono text-[13px]">{service.hostPort}</span> to container{' '}
                      <span className="font-mono text-[13px]">{service.internalPort}</span>
                    </>
                  ) : (
                    <>
                      Container <span className="font-mono text-[13px]">{service.internalPort}</span>
                    </>
                  )}
                </dd>
              </div>
            </dl>

            <h3 className="mt-7 mb-3 font-display text-[1rem] font-semibold text-ink">History</h3>
            {deployments.length === 0 ? (
              <p className="text-ink-2">Nothing deployed yet. Deploy builds the image and starts the container.</p>
            ) : (
              <Timeline aria-label="Deployments" className="deploy-timeline">
                {deployments.map((dep) => (
                  <TimelineItem key={dep.id} data-status={dep.status}>
                    <TimelineMarker />
                    <TimelineConnector />
                    <TimelineTitle>
                      <span className="capitalize">{dep.status}</span>
                      <span className="font-normal text-ink-3">
                        {' '}
                        on {engineName(dep.gatewayEngine)}, by {dep.triggeredBy}
                      </span>
                    </TimelineTitle>
                    <TimelineTime dateTime={dep.startedAt}>{formatTime(dep.startedAt)}</TimelineTime>
                    <TimelineDescription>
                      <details>
                        <summary className="cursor-pointer text-[13px] text-ink-2">Build log</summary>
                        <pre className="mt-2 max-h-48 overflow-auto rounded-md border border-rule bg-well p-3 font-mono text-[13px] leading-relaxed text-ink-2">
                          {dep.logs || 'No output'}
                        </pre>
                      </details>
                    </TimelineDescription>
                  </TimelineItem>
                ))}
              </Timeline>
            )}
          </TabsPanel>

          <TabsPanel value="logs">
            <div className="flex items-center justify-between gap-2">
              <SegmentedControl
                aria-label="Log source"
                value={logMode}
                onValueChange={(v) => v && setLogMode(v as 'container' | 'build')}
              >
                <SegmentedControlIndicator />
                <SegmentedControlItem value="container">Runtime</SegmentedControlItem>
                <SegmentedControlItem value="build">Build</SegmentedControlItem>
              </SegmentedControl>
              <Button data-size="sm" data-variant="ghost" onClick={() => void loadDetails()}>
                <RefreshCw aria-hidden="true" />
                Refresh
              </Button>
            </div>
            <pre className="mt-3 min-h-[22rem] overflow-auto rounded-md border border-rule bg-well p-4 font-mono text-[13px] leading-relaxed text-ink-2">
              {(logMode === 'container' ? logs.containerLogs : logs.deploymentLogs) || 'No output yet.'}
            </pre>
          </TabsPanel>

          <TabsPanel value="variables">
            <div className="flex items-start justify-between gap-3">
              <p className="max-w-[46ch] text-[14px] text-ink-2">
                Set in the container at start. Agents allowed to deploy also get{' '}
                <code>TAILRAIL_MCP_URL</code>.
              </p>
              <Button data-size="sm" data-variant="ghost" onClick={() => setShowSecrets((s) => !s)}>
                {showSecrets ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                {showSecrets ? 'Hide values' : 'Show values'}
              </Button>
            </div>

            <div className="mt-4 flex flex-col gap-2">
              {envPairs.length === 0 && <p className="text-ink-3">No variables. PORT is always set.</p>}
              {envPairs.map((pair) => (
                <div key={pair.id} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] items-center gap-2">
                  <Input
                    value={pair.key}
                    aria-label="Variable name"
                    onChange={(e) =>
                      setEnvPairs((prev) => prev.map((p) => (p.id === pair.id ? { ...p, key: e.target.value } : p)))
                    }
                    placeholder="NAME"
                    className="font-mono"
                  />
                  <Input
                    type={showSecrets ? 'text' : 'password'}
                    value={pair.value}
                    aria-label={`Value of ${pair.key || 'variable'}`}
                    onChange={(e) =>
                      setEnvPairs((prev) => prev.map((p) => (p.id === pair.id ? { ...p, value: e.target.value } : p)))
                    }
                    placeholder="value"
                    className="font-mono"
                  />
                  <Button
                    data-variant="ghost"
                    aria-label={`Delete ${pair.key || 'variable'}`}
                    onClick={() => setEnvPairs((prev) => prev.filter((p) => p.id !== pair.id))}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </div>
              ))}
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button
                data-size="sm"
                data-variant="ghost"
                onClick={() => setEnvPairs((prev) => [...prev, { id: nextEnvId(), key: '', value: '' }])}
              >
                <Plus aria-hidden="true" />
                Add variable
              </Button>
              <span className="flex-1" />
              <Button data-size="sm" disabled={busy === 'vars'} onClick={() => void handleSaveVars(false)}>
                Save
              </Button>
              <Button data-size="sm" data-variant="solid" disabled={busy === 'vars'} onClick={() => void handleSaveVars(true)}>
                Save and redeploy
              </Button>
            </div>
          </TabsPanel>

          <TabsPanel value="networking">
            {service.kind === 'database' ? (
              <>
                <h3 className="font-display text-[1rem] font-semibold text-ink">Direct TCP</h3>
                <p className="mt-1 text-[14px] text-ink-2">
                  Databases skip the gateway. Connect to the TCP address above from any machine on your tailnet.
                </p>
                <Field className="mt-4 max-w-[12rem]">
                  <FieldLabel>Container port</FieldLabel>
                  <Input
                    inputMode="numeric"
                    value={internalPort}
                    onChange={(e) => setInternalPort(e.target.value.replace(/[^0-9]/g, ''))}
                    className="font-mono"
                  />
                </Field>
              </>
            ) : (
              <>
            <Field>
              <FieldLabel>How it’s reached</FieldLabel>
              <RadioGroup
                value={exposureMode}
                onValueChange={(v) => v && setExposureMode(v as ExposureMode)}
                className="grid gap-2"
              >
                <ChoiceCard
                  value="gateway"
                  selected={exposureMode === 'gateway'}
                  color={engineVar(project.gatewayEngine)}
                  title={`Through the ${engineName(project.gatewayEngine)} gateway`}
                  detail={`:${project.gatewayPort}/${service.slug}/`}
                />
                <ChoiceCard
                  value="tailscale-sidecar"
                  selected={exposureMode === 'tailscale-sidecar'}
                  color="var(--color-sidecar)"
                  icon={<Shield className="h-4 w-4 text-sidecar" aria-hidden="true" />}
                  title="Its own tailnet address"
                  detail={`https://${tsHostname || service.slug}.${project.tailnetDomain}`}
                />
              </RadioGroup>
            </Field>

            {exposureMode === 'tailscale-sidecar' ? (
              <div className="mt-4 grid gap-3 min-[400px]:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                <Field>
                  <FieldLabel>Tailnet hostname</FieldLabel>
                  <Input value={tsHostname} onChange={(e) => setTsHostname(e.target.value)} className="font-mono" />
                </Field>
                <Field>
                  <FieldLabel>Container port</FieldLabel>
                  <Input
                    inputMode="numeric"
                    value={internalPort}
                    onChange={(e) => setInternalPort(e.target.value.replace(/[^0-9]/g, ''))}
                    className="font-mono"
                  />
                </Field>
              </div>
            ) : (
              <Field className="mt-4 max-w-[12rem]">
                <FieldLabel>Container port</FieldLabel>
                <Input
                  inputMode="numeric"
                  value={internalPort}
                  onChange={(e) => setInternalPort(e.target.value.replace(/[^0-9]/g, ''))}
                  className="font-mono"
                />
              </Field>
            )}

              </>
            )}

            <Button data-variant="solid" className="mt-4" disabled={busy === 'net'} onClick={() => void handleSaveNetworking()}>
              Save networking
            </Button>

            {sidecarFiles && service.kind !== 'database' && exposureMode === 'tailscale-sidecar' && (
              <div className="mt-7">
                <div className="flex items-center justify-between">
                  <h3 className="font-display text-[1rem] font-semibold text-ink">Sidecar compose file</h3>
                  <CopyButton text={sidecarFiles.composeYaml} label="Copy compose file" />
                </div>
                <pre className="mt-2 max-h-64 overflow-auto rounded-md border border-rule bg-well p-3 font-mono text-[13px] text-ink-2">
                  {sidecarFiles.composeYaml}
                </pre>
              </div>
            )}
          </TabsPanel>

          {isAgent && (
            <TabsPanel value="agent">
              {service.agentConfig?.deployedByAgentName && (
                <p className="mb-4 text-[14px] text-ink-2">
                  Deployed by <span className="font-semibold text-spawn">{service.agentConfig.deployedByAgentName}</span>
                </p>
              )}
              <Field>
                <FieldLabel>Role</FieldLabel>
                <Input
                  value={agentRole}
                  onChange={(e) => setAgentRole(e.target.value)}
                  placeholder="What this agent is for"
                />
              </Field>

              <Field className="mt-4 rounded-md border border-rule p-3.5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <FieldLabel className="text-ink">Can deploy other agents</FieldLabel>
                    <FieldDescription>
                      Gives the container <code>TAILRAIL_MCP_URL</code> and <code>TAILRAIL_AGENT_NAME</code> so it can
                      call <code>deploy_agent</code>.
                    </FieldDescription>
                  </div>
                  <Switch checked={canDeployAgents} onCheckedChange={setCanDeployAgents}>
                    <SwitchThumb />
                  </Switch>
                </div>
              </Field>

              <div className="mt-4 flex flex-wrap gap-2">
                <Button data-variant="solid" disabled={busy === 'agent'} onClick={() => void handleSaveAgent()}>
                  Save agent
                </Button>
                <Button onClick={() => onSpawnChildAgent(service.name)}>
                  <Bot aria-hidden="true" />
                  Deploy a child agent
                </Button>
              </div>
            </TabsPanel>
          )}
        </div>
      </Tabs>
    </div>
  );
}
