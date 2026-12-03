import React, { useEffect, useRef, useState } from 'react';
import { Check, FolderGit2, Loader2, Plus, Shield, Trash2, X } from 'lucide-react';
import { Button } from '@ui-sdk/react/button';
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/react/dialog';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { RadioGroup } from '@ui-sdk/react/radio';
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ui-sdk/react/select';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { api } from '../api';
import {
  Callout,
  ChoiceCard,
  engineName,
  engineVar,
  getProjectTypeMeta,
  isReachable,
  livePublicUrl,
  PROJECT_TYPES,
  ProjectTypeIcon,
} from './ui';
import type {
  ExposureMode,
  GatewayEngine,
  GitHubInspectResult,
  Project,
  ProjectType,
  Service,
  SourceType,
  SystemStatus,
} from '../../shared/types';

export type WizardLaunchOutcome = 'live' | 'partial' | 'failed';

interface ProjectSetupWizardProps {
  open: boolean;
  status: SystemStatus | null;
  initialProjectType?: ProjectType;
  initialGithubUrl?: string;
  onClose: () => void;
  onComplete: (project: Project, service: Service | null, outcome: WizardLaunchOutcome) => void;
}

type StepIndex = 1 | 2 | 3 | 4;
type ProvisionState = 'idle' | 'running' | 'done' | 'error';

interface ProvisionStep {
  id: string;
  label: string;
  detail: string;
  state: ProvisionState;
}

interface EnvRow {
  id: string;
  key: string;
  value: string;
}

const STEP_LABELS: Array<{ num: StepIndex; label: string }> = [
  { num: 1, label: 'Project' },
  { num: 2, label: 'Source' },
  { num: 3, label: 'Container' },
  { num: 4, label: 'Launch' },
];

function slugFromText(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36) || 'app'
  );
}

export function ProjectSetupWizard({
  open,
  status,
  initialProjectType = 'web-app',
  initialGithubUrl = '',
  onClose,
  onComplete,
}: ProjectSetupWizardProps) {
  const initialMeta = getProjectTypeMeta(initialProjectType);
  const envIdRef = useRef(0);
  const nextEnvId = () => `env-${++envIdRef.current}`;

  const [step, setStep] = useState<StepIndex>(1);

  const [projectType, setProjectType] = useState<ProjectType>(initialProjectType);
  const [projectName, setProjectName] = useState('');
  const [description, setDescription] = useState('');
  const [environment, setEnvironment] = useState<'production' | 'staging'>('production');
  const [gatewayEngine, setGatewayEngine] = useState<GatewayEngine>('nitro');

  const [sourceMode, setSourceMode] = useState<'git' | 'image' | 'local'>('git');
  const [githubUrl, setGithubUrl] = useState(initialGithubUrl);
  const [githubBranch, setGithubBranch] = useState('main');
  const [dockerImageRef, setDockerImageRef] = useState('nginx:alpine');
  const [localDirPath, setLocalDirPath] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [inspectResult, setInspectResult] = useState<GitHubInspectResult | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);

  const [serviceName, setServiceName] = useState('');
  const [internalPort, setInternalPort] = useState(initialMeta.defaultPort);
  const [portText, setPortText] = useState(String(initialMeta.defaultPort));
  const [exposureMode, setExposureMode] = useState<ExposureMode>('gateway');
  const [tailscaleHostname, setTailscaleHostname] = useState('');
  const [startContainer, setStartContainer] = useState(true);
  const [envRows, setEnvRows] = useState<EnvRow[]>([]);

  const [agentRole, setAgentRole] = useState('Autonomous tailnet agent');
  const [mcpEndpointPath, setMcpEndpointPath] = useState('/mcp');
  const [canDeployAgents, setCanDeployAgents] = useState(true);

  const [launching, setLaunching] = useState(false);
  const [retryingGateway, setRetryingGateway] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [gatewayError, setGatewayError] = useState<string | null>(null);
  const [createdProject, setCreatedProject] = useState<Project | null>(null);
  const [createdService, setCreatedService] = useState<Service | null>(null);
  const [deployLogs, setDeployLogs] = useState('');
  const [provisionSteps, setProvisionSteps] = useState<ProvisionStep[]>([]);

  const typeMeta = getProjectTypeMeta(projectType);
  const tailnetDomain = status?.tailscale.tailnetDomain || 'tailnet.ts.net';
  const tailscaleHost = status?.tailscale.online ? status.tailscale.selfTailscaleIp : '127.0.0.1';
  const effectiveServiceName =
    serviceName.trim() || slugFromText(projectName || inspectResult?.suggestedName || typeMeta.shortLabel);
  const effectiveSlug = slugFromText(effectiveServiceName);

  useEffect(() => {
    if (open && initialGithubUrl.trim()) {
      void runInspect(initialGithubUrl.trim());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const handleSelectProjectType = (nextType: ProjectType) => {
    setProjectType(nextType);
    const meta = getProjectTypeMeta(nextType);
    if (!inspectResult) {
      setInternalPort(meta.defaultPort);
      setPortText(String(meta.defaultPort));
    }
    if (nextType === 'ai-agent') {
      setAgentRole('Autonomous tailnet agent');
      setCanDeployAgents(true);
    } else if (nextType === 'mcp-server') {
      setAgentRole('Private MCP tool server');
      setCanDeployAgents(false);
    }
  };

  const runInspect = async (urlOverride?: string) => {
    const targetUrl = (urlOverride ?? githubUrl).trim();
    if (!targetUrl) {
      setInspectError('Enter a repository URL or owner/repo first.');
      return;
    }
    setInspecting(true);
    setInspectError(null);
    try {
      const result = await api.inspectGitHub(targetUrl, githubBranch.trim() || undefined);
      setInspectResult(result);
      setGithubUrl(result.repoUrl);
      if (result.defaultBranch) setGithubBranch(result.defaultBranch);
      if (!projectName.trim() && result.suggestedName) setProjectName(result.suggestedName);
      if (!description.trim() && result.description) setDescription(result.description);
      if (!serviceName.trim() && result.suggestedName) setServiceName(result.suggestedName);
      if (result.suggestedPort) {
        setInternalPort(result.suggestedPort);
        setPortText(String(result.suggestedPort));
      }
      if (result.suggestedEnvKeys.length > 0 && envRows.length === 0) {
        setEnvRows(result.suggestedEnvKeys.slice(0, 8).map((key) => ({ id: nextEnvId(), key, value: '' })));
      }
      if (result.reachable && result.detectedType && initialGithubUrl) {
        setProjectType(result.detectedType);
      }
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : String(err));
    } finally {
      setInspecting(false);
    }
  };

  const canProceedFromStep = (current: StepIndex): boolean => {
    if (current === 1) return projectName.trim().length > 0;
    if (current === 2) {
      if (sourceMode === 'git') return githubUrl.trim().length > 0;
      if (sourceMode === 'image') return dockerImageRef.trim().length > 0;
      return localDirPath.trim().length > 0;
    }
    if (current === 3) return effectiveServiceName.length > 0 && internalPort >= 1 && internalPort <= 65535;
    return true;
  };

  const buildInitialChecklist = (): ProvisionStep[] => [
    {
      id: 'project',
      label: 'Create the project',
      detail: `${projectName.trim()}, ${typeMeta.label}, ${engineName(gatewayEngine)} gateway`,
      state: 'idle',
    },
    {
      id: 'source',
      label:
        sourceMode === 'git'
          ? 'Clone the repository and build the image'
          : sourceMode === 'image'
            ? 'Pull the image'
            : 'Build the image from the folder',
      detail:
        sourceMode === 'git'
          ? `${githubUrl.trim()}, branch ${githubBranch.trim() || 'main'}`
          : sourceMode === 'image'
            ? dockerImageRef.trim()
            : localDirPath.trim(),
      state: 'idle',
    },
    {
      id: 'container',
      label: startContainer ? 'Start the container and route it' : 'Save the container settings',
      detail:
        exposureMode === 'tailscale-sidecar'
          ? `https://${tailscaleHostname.trim() || effectiveSlug}.${tailnetDomain}`
          : `http://${tailscaleHost}/${effectiveSlug}/ once the gateway port is assigned`,
      state: 'idle',
    },
  ];

  const goToStep = (next: StepIndex) => {
    setStep(next);
  };

  const updateStepState = (id: string, state: ProvisionState, detail?: string) => {
    setProvisionSteps((prev) =>
      prev.map((item) => (item.id === id ? { ...item, state, detail: detail ?? item.detail } : item)),
    );
  };

  const handleLaunch = async () => {
    setLaunching(true);
    setLaunchError(null);
    setGatewayError(null);
    setDeployLogs('');
    setProvisionSteps(buildInitialChecklist());

    try {
      updateStepState('project', 'running');
      const { project } = await api.createProject({
        name: projectName.trim(),
        description: description.trim(),
        environment,
        gatewayEngine,
        projectType,
        githubUrl: sourceMode === 'git' ? githubUrl.trim() : null,
        githubBranch: sourceMode === 'git' ? githubBranch.trim() || 'main' : 'main',
      });
      setCreatedProject(project);
      updateStepState(
        'project',
        'done',
        `${project.name} on ${engineName(project.gatewayEngine)}, port ${project.gatewayPort}`,
      );
      if (exposureMode === 'gateway') {
        updateStepState('container', 'idle', `http://${tailscaleHost}:${project.gatewayPort}/${effectiveSlug}/`);
      }

      updateStepState('source', 'running');
      const envObject: Record<string, string> = {};
      for (const row of envRows) {
        const key = row.key.trim();
        if (key && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
          envObject[key] = row.value;
        }
      }

      const sourceType: SourceType = sourceMode;
      const sourceRef =
        sourceMode === 'git'
          ? githubUrl.trim()
          : sourceMode === 'image'
            ? dockerImageRef.trim()
            : localDirPath.trim();

      const kind = typeMeta.defaultKind;
      const servicePayload: Record<string, unknown> = {
        name: effectiveServiceName,
        kind,
        sourceType,
        sourceRef,
        gitBranch: sourceMode === 'git' ? githubBranch.trim() || 'main' : undefined,
        internalPort: Number(internalPort) || typeMeta.defaultPort,
        exposureMode,
        tailscaleHostname:
          exposureMode === 'tailscale-sidecar' ? tailscaleHostname.trim() || effectiveSlug : undefined,
        startContainer,
        env: envObject,
        agentConfig:
          kind === 'agent' || kind === 'mcp'
            ? {
                role: agentRole.trim() || typeMeta.label,
                canDeployAgents,
                mcpEndpointPath: mcpEndpointPath.startsWith('/') ? mcpEndpointPath : `/${mcpEndpointPath}`,
                deployedByAgentName: 'human',
              }
            : null,
      };

      updateStepState('container', 'running');
      const res = await api.createService(project.id, servicePayload);
      let combinedLogs = res.logs || '';

      if (res.service.status === 'failed') {
        setCreatedService(res.service);
        setDeployLogs(combinedLogs);
        updateStepState('source', 'done');
        updateStepState('container', 'error', res.service.lastError || 'The container didn’t start');
        setLaunchError(res.service.lastError || 'The container didn’t start. The build log below shows why.');
      } else {
        updateStepState('source', 'done');
        let gwErrMsg: string | null = null;
        let finalProject = project;
        if (startContainer && exposureMode === 'gateway') {
          try {
            const gw = await api.deployGateway(project.id);
            finalProject = gw.project;
            setCreatedProject(gw.project);
            if (gw.log) {
              combinedLogs = [combinedLogs, `[gateway] ${gw.log}`].filter(Boolean).join('\n');
            }
            if (!isReachable(res.service, gw.project)) {
              gwErrMsg = gw.log || 'The gateway didn’t apply the route.';
            }
          } catch (gwErr) {
            gwErrMsg = gwErr instanceof Error ? gwErr.message : String(gwErr);
            combinedLogs = [combinedLogs, `[gateway-error] ${gwErrMsg}`].filter(Boolean).join('\n');
          }
        }
        setCreatedService(res.service);
        setDeployLogs(combinedLogs);
        if (gwErrMsg) {
          setGatewayError(gwErrMsg);
          updateStepState('container', 'error', `Container started, but the gateway route failed: ${gwErrMsg}`);
        } else {
          setGatewayError(null);
          const liveUrl = livePublicUrl(res.service, finalProject) ?? res.service.publicUrl;
          updateStepState(
            'container',
            'done',
            res.service.containerId
              ? `Running at ${liveUrl}`
              : `Saved, will be served at ${res.service.publicUrl}`,
          );
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLaunchError(msg);
      setProvisionSteps((prev) =>
        prev.map((item) => (item.state === 'running' ? { ...item, state: 'error', detail: msg } : item)),
      );
    } finally {
      setLaunching(false);
    }
  };

  const handleRetryGateway = async () => {
    if (!createdProject || !createdService) return;
    setRetryingGateway(true);
    updateStepState('container', 'running', 'Retrying the gateway route');
    try {
      const gw = await api.deployGateway(createdProject.id);
      if (gw.log) {
        setDeployLogs((prev) => [prev, `[gateway] ${gw.log}`].filter(Boolean).join('\n'));
      }
      const refreshed = await api.getCanvas(createdProject.id).catch(() => null);
      const nextProject = refreshed?.project ?? gw.project;
      const nextService = refreshed?.services.find((s) => s.id === createdService.id) ?? createdService;
      setCreatedProject(nextProject);
      setCreatedService(nextService);

      if (!isReachable(nextService, nextProject)) {
        const msg = gw.log || 'The gateway didn’t apply the route.';
        setGatewayError(msg);
        updateStepState('container', 'error', `Container started, but the gateway route failed: ${msg}`);
      } else {
        setGatewayError(null);
        const liveUrl = livePublicUrl(nextService, nextProject) ?? nextService.publicUrl;
        updateStepState('container', 'done', `Running at ${liveUrl}`);
      }
    } catch (gwErr) {
      const msg = gwErr instanceof Error ? gwErr.message : String(gwErr);
      setDeployLogs((prev) => [prev, `[gateway-error] ${msg}`].filter(Boolean).join('\n'));
      setGatewayError(msg);
      updateStepState('container', 'error', `Container started, but the gateway route failed: ${msg}`);
    } finally {
      setRetryingGateway(false);
    }
  };

  const busy = launching || retryingGateway;
  const done = !!createdService && !launching && !retryingGateway && !launchError && !gatewayError;
  const partialFailure = !!createdService && !launching && !launchError && !!gatewayError;
  const line = engineVar(gatewayEngine);

  return (
    <Dialog
      open={open}
      dismissible={!busy}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy) onClose();
      }}
    >
      <DialogBackdrop />
      <DialogContent className="flex max-h-[92dvh] w-[min(50rem,calc(100vw-1.5rem))] flex-col gap-0 overflow-hidden p-0">
        <div className="flex items-start justify-between gap-4 px-6 pt-5">
          <div className="flex flex-col gap-1">
            <DialogTitle>New project</DialogTitle>
            <DialogDescription>
              Step {step} of 4. {step === 1 ? 'Name it and pick what it runs.' : step === 2 ? 'Point it at the code.' : step === 3 ? 'Set up the container and its route.' : retryingGateway ? 'Retrying the gateway route.' : done ? 'It’s live.' : partialFailure ? 'The container started, but the route didn’t.' : launchError ? 'Launch stopped.' : 'Check the plan, then launch.'}
            </DialogDescription>
          </div>
          <DialogClose aria-label="Close" data-variant="ghost" disabled={busy}>
            <X aria-hidden="true" />
          </DialogClose>
        </div>

        <nav aria-label="Setup steps" className="px-6 pt-5 pb-4">
          <ol className="grid grid-cols-4">
            {STEP_LABELS.map((item, i) => {
              const active = step === item.num;
              const completed = step > item.num || done;
              const clickable = !launching && !createdProject && item.num < step;
              const last = i === STEP_LABELS.length - 1;
              return (
                <li key={item.num} className="relative">
                  {!last && (
                    <span
                      aria-hidden="true"
                      className="absolute top-[7px] left-2 right-0 h-1"
                      style={{ background: completed ? line : 'var(--color-rule)' }}
                    />
                  )}
                  <button
                    type="button"
                    disabled={!clickable}
                    aria-current={active ? 'step' : undefined}
                    onClick={() => clickable && setStep(item.num)}
                    className="relative flex flex-col items-start gap-2 rounded-sm text-left disabled:cursor-default"
                  >
                    <span
                      aria-hidden="true"
                      className="flex h-[18px] w-[18px] items-center justify-center rounded-full bg-sheet"
                      style={{
                        boxShadow: `inset 0 0 0 3.5px ${completed || active ? line : 'var(--color-rule-strong)'}`,
                      }}
                    >
                      {completed && <span className="h-1.5 w-1.5 rounded-full" style={{ background: line }} />}
                    </span>
                    <span
                      className={`text-[14px] leading-none font-semibold whitespace-nowrap ${
                        active ? 'text-ink' : completed ? 'text-ink-2 max-sm:sr-only' : 'text-ink-3 max-sm:sr-only'
                      }`}
                    >
                      {item.label}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        <div className="min-h-0 flex-1 overflow-y-auto border-t border-rule px-6 py-6">
          {step === 1 && (
            <div className="flex flex-col gap-6">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel>Project name</FieldLabel>
                  <Input
                    required
                    autoFocus
                    value={projectName}
                    onChange={(e) => setProjectName(e.target.value)}
                    placeholder="e.g. notes-app"
                  />
                </Field>
                <Field>
                  <FieldLabel>Description</FieldLabel>
                  <Input
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Optional"
                  />
                </Field>
              </div>

              <Field>
                <FieldLabel>What it runs</FieldLabel>
                <RadioGroup
                  value={projectType}
                  onValueChange={(v) => v && handleSelectProjectType(v as ProjectType)}
                  className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3"
                >
                  {PROJECT_TYPES.map((pt) => (
                    <ChoiceCard
                      key={pt.type}
                      value={pt.type}
                      selected={projectType === pt.type}
                      color="var(--color-ink)"
                      icon={<ProjectTypeIcon type={pt.type} className="h-4 w-4" />}
                      title={pt.label}
                      detail={<span className="font-sans text-[13px] whitespace-normal text-ink-2">{pt.summary}</span>}
                    />
                  ))}
                </RadioGroup>
              </Field>

              <div className="grid gap-4 sm:grid-cols-2">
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
                  <FieldDescription>You can switch later without redeploying services.</FieldDescription>
                </Field>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="flex flex-col gap-5">
              <Field>
                <FieldLabel>Where the code comes from</FieldLabel>
                <SegmentedControl
                  value={sourceMode}
                  onValueChange={(v) => v && setSourceMode(v as 'git' | 'image' | 'local')}
                  className="w-full"
                >
                  <SegmentedControlIndicator />
                  <SegmentedControlItem value="git">GitHub</SegmentedControlItem>
                  <SegmentedControlItem value="image">
                    <span className="max-[399px]:hidden">Docker image</span>
                    <span className="min-[400px]:hidden">Image</span>
                  </SegmentedControlItem>
                  <SegmentedControlItem value="local">
                    <span className="max-[399px]:hidden">Local folder</span>
                    <span className="min-[400px]:hidden">Folder</span>
                  </SegmentedControlItem>
                </SegmentedControl>
              </Field>

              {sourceMode === 'git' && (
                <>
                  <Field>
                    <FieldLabel>Repository</FieldLabel>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <div className="relative flex-1">
                        <FolderGit2
                          className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-ink-3"
                          aria-hidden="true"
                        />
                        <Input
                          value={githubUrl}
                          onChange={(e) => setGithubUrl(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void runInspect();
                            }
                          }}
                          placeholder="github.com/owner/repo"
                          className="w-full pl-9 font-mono"
                        />
                      </div>
                      <Button disabled={inspecting || !githubUrl.trim()} onClick={() => void runInspect()}>
                        {inspecting && <Loader2 className="animate-spin" aria-hidden="true" />}
                        {inspecting ? 'Checking' : 'Check repo'}
                      </Button>
                    </div>
                    <FieldDescription>
                      TailRail reads the repo for a Dockerfile, runtime, port and .env.example before building.
                    </FieldDescription>
                  </Field>

                  {inspectError && <Callout tone="bad" title="Couldn’t read that repository">{inspectError}</Callout>}

                  {inspectResult && (
                    <div className="rounded-md border border-rule bg-well p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="flex items-center gap-2 font-mono text-[13px] font-medium text-ink">
                          <span className="lamp" data-status={inspectResult.reachable ? 'running' : 'deploying'} aria-hidden="true" />
                          {inspectResult.owner}/{inspectResult.repo}
                        </span>
                        <span className="text-[13px] text-ink-3">
                          {inspectResult.reachable ? inspectResult.detectedRuntime : 'Not reachable, set it up by hand'}
                        </span>
                      </div>
                      {inspectResult.note && <p className="mt-2 text-[14px] text-ink-2">{inspectResult.note}</p>}
                      <dl className="mt-3 grid gap-3 border-t border-rule pt-3 text-[14px] sm:grid-cols-3">
                        <div>
                          <dt className="text-ink-3">Build</dt>
                          <dd className="text-ink">{inspectResult.hasDockerfile ? 'Repo Dockerfile' : 'Generated Dockerfile'}</dd>
                        </div>
                        <div>
                          <dt className="text-ink-3">Port</dt>
                          <dd className="font-mono text-[13px] text-ink">:{inspectResult.suggestedPort}</dd>
                        </div>
                        <div>
                          <dt className="text-ink-3">Looks like</dt>
                          <dd className="text-ink">{getProjectTypeMeta(inspectResult.detectedType).label}</dd>
                        </div>
                      </dl>
                      {inspectResult.reachable && inspectResult.detectedType !== projectType && (
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-rule pt-3 text-[14px]">
                          <span className="text-ink-2">
                            You picked {typeMeta.label}, but this looks like {getProjectTypeMeta(inspectResult.detectedType).label}.
                          </span>
                          <Button data-size="sm" onClick={() => handleSelectProjectType(inspectResult.detectedType)}>
                            Use {getProjectTypeMeta(inspectResult.detectedType).label}
                          </Button>
                        </div>
                      )}
                    </div>
                  )}

                  <Field>
                    <FieldLabel>Branch</FieldLabel>
                    {inspectResult && inspectResult.branches.length > 1 ? (
                      <Select value={githubBranch} onValueChange={(v) => v && setGithubBranch(v)} items={inspectResult.branches}>
                        <SelectTrigger className="w-full font-mono sm:w-72">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {inspectResult.branches.map((b) => (
                            <SelectItem key={b} value={b} className="font-mono">
                              {b}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Input
                        value={githubBranch}
                        onChange={(e) => setGithubBranch(e.target.value)}
                        placeholder="main"
                        className="w-full font-mono sm:w-72"
                      />
                    )}
                    <FieldDescription>{typeMeta.dockerHint}</FieldDescription>
                  </Field>
                </>
              )}

              {sourceMode === 'image' && (
                <Field>
                  <FieldLabel>Image</FieldLabel>
                  <Input
                    value={dockerImageRef}
                    onChange={(e) => setDockerImageRef(e.target.value)}
                    placeholder="ghcr.io/owner/app:latest"
                    className="font-mono"
                  />
                </Field>
              )}

              {sourceMode === 'local' && (
                <Field>
                  <FieldLabel>Folder path on this machine</FieldLabel>
                  <Input
                    value={localDirPath}
                    onChange={(e) => setLocalDirPath(e.target.value)}
                    placeholder="/home/you/projects/app"
                    className="font-mono"
                  />
                </Field>
              )}
            </div>
          )}

          {step === 3 && (
            <div className="flex flex-col gap-6">
              <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                <Field>
                  <FieldLabel>Service name</FieldLabel>
                  <Input
                    value={serviceName}
                    onChange={(e) => setServiceName(e.target.value)}
                    placeholder={effectiveServiceName}
                  />
                </Field>
                <Field>
                  <FieldLabel>Container port</FieldLabel>
                  <Input
                    inputMode="numeric"
                    value={portText}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/[^0-9]/g, '');
                      setPortText(digits);
                      setInternalPort(Number(digits));
                    }}
                    className="font-mono"
                  />
                </Field>
              </div>

              <Field>
                <FieldLabel>How it’s reached</FieldLabel>
                <RadioGroup
                  value={exposureMode}
                  onValueChange={(v) => v && setExposureMode(v as ExposureMode)}
                  className="grid gap-2 sm:grid-cols-2"
                >
                  <ChoiceCard
                    value="gateway"
                    selected={exposureMode === 'gateway'}
                    color={line}
                    title={`Through the ${engineName(gatewayEngine)} gateway`}
                    detail={`${tailscaleHost}:<port>/${effectiveSlug}/`}
                  />
                  <ChoiceCard
                    value="tailscale-sidecar"
                    selected={exposureMode === 'tailscale-sidecar'}
                    color="var(--color-sidecar)"
                    icon={<Shield className="h-4 w-4 text-sidecar" aria-hidden="true" />}
                    title="Its own tailnet address"
                    detail={`${tailscaleHostname.trim() || effectiveSlug}.${tailnetDomain}`}
                  />
                </RadioGroup>
              </Field>

              {exposureMode === 'tailscale-sidecar' && (
                <Field>
                  <FieldLabel>Tailnet hostname</FieldLabel>
                  <Input
                    value={tailscaleHostname}
                    onChange={(e) => setTailscaleHostname(e.target.value)}
                    placeholder={effectiveSlug}
                    className="font-mono sm:w-72"
                  />
                </Field>
              )}

              {(projectType === 'ai-agent' || projectType === 'mcp-server') && (
                <div className="grid gap-4 rounded-md border border-rule bg-well p-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel>{projectType === 'ai-agent' ? 'Agent role' : 'What the server offers'}</FieldLabel>
                    <Input value={agentRole} onChange={(e) => setAgentRole(e.target.value)} />
                  </Field>
                  <Field>
                    <FieldLabel>MCP endpoint path</FieldLabel>
                    <Input value={mcpEndpointPath} onChange={(e) => setMcpEndpointPath(e.target.value)} className="font-mono" />
                  </Field>
                  <label className="flex cursor-pointer items-center justify-between gap-4 sm:col-span-2">
                    <span className="text-[14px] text-ink">Let it deploy other services through TailRail</span>
                    <Switch checked={canDeployAgents} onCheckedChange={setCanDeployAgents}>
                      <SwitchThumb />
                    </Switch>
                  </label>
                </div>
              )}

              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-ink-2">Environment variables</span>
                  <Button
                    data-size="sm"
                    data-variant="ghost"
                    onClick={() => setEnvRows((prev) => [...prev, { id: nextEnvId(), key: '', value: '' }])}
                  >
                    <Plus aria-hidden="true" />
                    Add variable
                  </Button>
                </div>
                {envRows.length === 0 ? (
                  <p className="mt-1 text-[14px] text-ink-3">
                    PORT={internalPort || 'unset'} is set for you. Add keys, tokens or database URLs here.
                  </p>
                ) : (
                  <div className="mt-2 flex flex-col gap-2">
                    {envRows.map((row) => (
                      <div key={row.id} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] items-center gap-2">
                        <Input
                          value={row.key}
                          onChange={(e) =>
                            setEnvRows((prev) => prev.map((item) => (item.id === row.id ? { ...item, key: e.target.value } : item)))
                          }
                          placeholder="NAME"
                          aria-label="Variable name"
                          className="font-mono"
                        />
                        <Input
                          value={row.value}
                          onChange={(e) =>
                            setEnvRows((prev) => prev.map((item) => (item.id === row.id ? { ...item, value: e.target.value } : item)))
                          }
                          placeholder="value"
                          aria-label={`Value of ${row.key || 'variable'}`}
                          className="font-mono"
                        />
                        <Button
                          data-variant="ghost"
                          onClick={() => setEnvRows((prev) => prev.filter((item) => item.id !== row.id))}
                          aria-label={`Delete ${row.key || 'variable'}`}
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <label className="flex cursor-pointer items-center justify-between gap-4 border-t border-rule pt-4">
                <span className="text-[14px] text-ink">Build and start the container when I launch</span>
                <Switch checked={startContainer} onCheckedChange={setStartContainer}>
                  <SwitchThumb />
                </Switch>
              </label>
            </div>
          )}

          {step === 4 && (
            <div className="flex flex-col gap-5">
              <ol aria-label="Launch plan" className="flex flex-col">
                {(provisionSteps.length ? provisionSteps : buildInitialChecklist()).map((item, idx, arr) => {
                  const color =
                    item.state === 'done'
                      ? 'var(--color-ok)'
                      : item.state === 'error'
                        ? 'var(--color-bad)'
                        : item.state === 'running'
                          ? 'var(--color-warn)'
                          : 'var(--color-rule-strong)';
                  return (
                    <li key={item.id} className="relative flex gap-4 pb-5 last:pb-0">
                      {idx < arr.length - 1 && (
                        <span
                          aria-hidden="true"
                          className="absolute top-4 bottom-0 left-[7px] w-1"
                          style={{ background: item.state === 'done' ? line : 'var(--color-rule)' }}
                        />
                      )}
                      <span
                        aria-hidden="true"
                        className="relative mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-sheet"
                        style={{ boxShadow: `inset 0 0 0 3.5px ${color}` }}
                      >
                        {item.state === 'done' && <Check className="h-2.5 w-2.5 text-ok" strokeWidth={4} />}
                        {item.state === 'running' && <span className="lamp h-1.5 w-1.5" data-status="deploying" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-ink">
                          {item.label}
                          <span className="sr-only">
                            {item.state === 'done' ? ', done' : item.state === 'running' ? ', in progress' : item.state === 'error' ? ', failed' : ''}
                          </span>
                        </div>
                        <div className={`mt-0.5 text-[14px] leading-snug [overflow-wrap:anywhere] ${item.state === 'error' ? 'text-bad' : 'text-ink-2'}`}>
                          {item.detail}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>

              {launchError && <Callout tone="bad" title="Launch stopped">{launchError}</Callout>}

              {partialFailure && createdService && (
                <Callout tone="bad" title={`${createdService.name} started, but the route didn’t`}>
                  <p className="[overflow-wrap:anywhere]">{gatewayError}</p>
                  {createdService.publicUrl && (
                    <p className="mt-1 font-mono text-[13px] text-ink-3 [overflow-wrap:anywhere]">{createdService.publicUrl}</p>
                  )}
                </Callout>
              )}

              {done && createdService && createdProject && (() => {
                const liveUrl = livePublicUrl(createdService, createdProject);
                return (
                  <Callout tone="ok" title={`${createdService.name} is ${createdService.status === 'running' ? 'running' : 'saved'}`}>
                    {liveUrl && liveUrl.startsWith('http') ? (
                      <a href={liveUrl} target="_blank" rel="noreferrer" className="font-mono text-[13px]">
                        {liveUrl}
                      </a>
                    ) : (
                      <span className="font-mono text-[13px]">{createdService.publicUrl}</span>
                    )}
                  </Callout>
                );
              })()}

              {deployLogs && (
                <details open={!!launchError || !!gatewayError}>
                  <summary className="cursor-pointer text-[14px] font-semibold text-ink-2">Build and container log</summary>
                  <pre className="mt-2 max-h-56 overflow-auto rounded-md border border-rule bg-well p-3.5 font-mono text-[13px] leading-relaxed text-ink-2">
                    {deployLogs}
                  </pre>
                </details>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-rule px-6 py-4">
          <div>
            {step > 1 && !createdProject && (
              <Button data-variant="ghost" disabled={busy} onClick={() => setStep((s) => Math.max(1, s - 1) as StepIndex)}>
                Back
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {!launching && createdProject ? (
              partialFailure ? (
                <>
                  <Button disabled={retryingGateway} onClick={() => onComplete(createdProject, createdService, 'partial')}>
                    Open the map
                  </Button>
                  <Button data-variant="solid" disabled={retryingGateway} onClick={() => void handleRetryGateway()}>
                    {retryingGateway && <Loader2 className="animate-spin" aria-hidden="true" />}
                    {retryingGateway ? 'Retrying gateway' : 'Retry gateway'}
                  </Button>
                </>
              ) : (
                <Button data-variant="solid" onClick={() => onComplete(createdProject, createdService, launchError ? 'failed' : 'live')}>
                  Open the map
                </Button>
              )
            ) : step < 4 ? (
              <Button data-variant="solid" disabled={!canProceedFromStep(step)} onClick={() => goToStep((step + 1) as StepIndex)}>
                Continue
              </Button>
            ) : (
              <Button data-variant="solid" disabled={launching} onClick={() => void handleLaunch()}>
                {launching && <Loader2 className="animate-spin" aria-hidden="true" />}
                {launching ? 'Launching' : startContainer ? 'Launch' : 'Create project'}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
