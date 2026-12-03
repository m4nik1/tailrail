import React, { useState } from 'react';
import { Shield, X } from 'lucide-react';
import { Button } from '@ui-sdk/react/button';
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@ui-sdk/react/dialog';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { RadioGroup } from '@ui-sdk/react/radio';
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { Textarea } from '@ui-sdk/react/textarea';
import type { ExposureMode, Project, ServiceKind, SourceType } from '../../shared/types';
import { ChoiceCard, engineName, engineVar, KIND_LABEL, KindIcon } from './ui';

interface CreateModalProps {
  open: boolean;
  project: Project;
  defaultParentAgent?: string | null;
  onClose: () => void;
  onSubmit: (payload: Record<string, unknown>) => Promise<void>;
}

const DEFAULT_INLINE_CODE = `import http from 'node:http';
const port = Number(process.env.PORT || 3000);
http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({
    service: process.env.TAILRAIL_SERVICE_NAME || 'app',
    engine: process.env.TAILRAIL_GATEWAY_ENGINE || 'nitro',
    mcpUrl: process.env.TAILRAIL_MCP_URL || null,
    ok: true,
    time: new Date().toISOString()
  }, null, 2));
}).listen(port, '0.0.0.0', () => console.log('Listening on :' + port));
`;

const KINDS: ServiceKind[] = ['app', 'agent', 'mcp', 'database'];

const SOURCE_LABEL: Record<SourceType, string> = {
  inline: 'Code',
  image: 'Image',
  git: 'Git repo',
  local: 'Folder',
};

const SOURCES = ['inline', 'image', 'git', 'local'] as const;

/** The port an image usually listens on, so the default matches what will actually answer. */
function imagePort(ref: string): number {
  const withoutDigest = ref.trim().toLowerCase().split('@')[0];
  const lastSegment = withoutDigest.split('/').pop() || '';
  const name = lastSegment.split(':')[0];
  const known: Record<string, number> = {
    nginx: 80,
    httpd: 80,
    caddy: 80,
    traefik: 80,
    postgres: 5432,
    mysql: 3306,
    mariadb: 3306,
    redis: 6379,
    valkey: 6379,
    mongo: 27017,
    rabbitmq: 5672,
    grafana: 3000,
    prometheus: 9090,
    minio: 9000,
  };
  return known[name] ?? 3000;
}

interface KindDraft {
  name: string;
  sourceType: SourceType;
  refs: Record<Exclude<SourceType, 'inline'>, string>;
  port: string;
  portTouched: boolean;
}

function defaultKindDraft(kind: ServiceKind, defaultParentAgent?: string | null): KindDraft {
  if (kind === 'database') {
    return {
      name: 'postgres-db',
      sourceType: 'image',
      refs: { image: 'postgres:16-alpine', git: '', local: '' },
      port: '5432',
      portTouched: false,
    };
  }
  return {
    name: kind === 'agent' ? (defaultParentAgent ? 'worker-agent' : 'my-agent') : kind === 'mcp' ? 'tools-mcp' : 'my-app',
    sourceType: 'inline',
    refs: { image: 'nginx:alpine', git: '', local: '' },
    port: '3000',
    portTouched: false,
  };
}

export function CreateModal({ open, project, defaultParentAgent, onClose, onSubmit }: CreateModalProps) {
  const initialKind: ServiceKind = defaultParentAgent ? 'agent' : 'app';
  const [kind, setKind] = useState<ServiceKind>(initialKind);
  const [kindDrafts, setKindDrafts] = useState<Partial<Record<ServiceKind, KindDraft>>>(() => ({
    [initialKind]: defaultKindDraft(initialKind, defaultParentAgent),
  }));
  const [inlineCode, setInlineCode] = useState(DEFAULT_INLINE_CODE);
  const [exposureMode, setExposureMode] = useState<ExposureMode>('gateway');
  const [role, setRole] = useState('Agent service on the tailnet');
  const [canDeployAgents, setCanDeployAgents] = useState(true);
  const [deployedBy, setDeployedBy] = useState(defaultParentAgent || 'human');
  const [startContainer, setStartContainer] = useState(true);
  const [showCode, setShowCode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const draft = kindDrafts[kind] ?? defaultKindDraft(kind, defaultParentAgent);
  const { name, sourceType, port: internalPort } = draft;
  const sourceRef = sourceType === 'inline' ? '' : draft.refs[sourceType];

  const updateDraft = (updater: (cur: KindDraft) => KindDraft) => {
    setKindDrafts((prev) => {
      const cur = prev[kind] ?? defaultKindDraft(kind, defaultParentAgent);
      return { ...prev, [kind]: updater(cur) };
    });
  };

  const setName = (value: string) => {
    updateDraft((cur) => ({ ...cur, name: value }));
  };

  const selectSource = (next: SourceType) => {
    updateDraft((cur) => ({
      ...cur,
      sourceType: next,
      port: cur.portTouched ? cur.port : String(next === 'image' ? imagePort(cur.refs.image) : 3000),
    }));
  };

  const setSourceRef = (value: string) => {
    if (sourceType === 'inline') return;
    updateDraft((cur) => ({
      ...cur,
      refs: { ...cur.refs, [sourceType]: value },
      port: sourceType === 'image' && !cur.portTouched ? String(imagePort(value)) : cur.port,
    }));
  };

  const setPort = (value: string) => {
    updateDraft((cur) => ({ ...cur, port: value, portTouched: true }));
  };

  const selectKind = (next: ServiceKind) => {
    setKind(next);
    setKindDrafts((prev) => (prev[next] ? prev : { ...prev, [next]: defaultKindDraft(next, defaultParentAgent) }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    const port = Number(internalPort) || 3000;
    try {
      await onSubmit({
        name: name.trim(),
        kind,
        sourceType,
        sourceRef: sourceType === 'inline' ? `inline://${name.trim()}` : sourceRef.trim(),
        inlineFiles:
          sourceType === 'inline'
            ? {
                'server.mjs': inlineCode,
                Dockerfile: `FROM node:22-alpine\nWORKDIR /app\nCOPY server.mjs .\nEXPOSE ${port}\nCMD ["node", "server.mjs"]\n`,
              }
            : null,
        internalPort: port,
        exposureMode,
        startContainer,
        env:
          kind === 'database'
            ? { POSTGRES_USER: 'tailrail', POSTGRES_PASSWORD: 'tailrail-password', POSTGRES_DB: 'app' }
            : {},
        agentConfig:
          kind === 'agent' || kind === 'mcp'
            ? { role, canDeployAgents, deployedByAgentName: deployedBy || 'human', mcpEndpointPath: '/mcp' }
            : null,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const isAgent = kind === 'agent' || kind === 'mcp';
  const slug = name.trim() || 'app';

  return (
    <Dialog
      open={open}
      dismissible={!submitting}
      onOpenChange={(next) => {
        if (!next && !submitting) onClose();
      }}
    >
      <DialogBackdrop />
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] w-[min(38rem,calc(100vw-2rem))] flex-col gap-0 overflow-hidden p-0">
        <div className="flex items-start justify-between gap-4 px-6 pt-5 pb-4">
          <div className="flex min-w-0 flex-col gap-1">
            <DialogTitle>Add a service to {project.name}</DialogTitle>
            <DialogDescription>It gets a route on the map as soon as it’s created.</DialogDescription>
          </div>
          <DialogClose aria-label="Close" data-variant="ghost" disabled={submitting}>
            <X aria-hidden="true" />
          </DialogClose>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 pb-5">
          <Field>
            <FieldLabel>Kind</FieldLabel>
            <RadioGroup
              value={kind}
              onValueChange={(v) => v && selectKind(v as ServiceKind)}
              className="grid grid-cols-2 gap-2 sm:grid-cols-4"
            >
              {KINDS.map((k) => (
                <ChoiceCard
                  key={k}
                  value={k}
                  selected={kind === k}
                  color="var(--color-ink)"
                  icon={<KindIcon kind={k} className="h-4 w-4" />}
                  title={k === 'database' ? 'Postgres' : k === 'mcp' ? 'MCP' : KIND_LABEL[k]}
                />
              ))}
            </RadioGroup>
          </Field>

          <Field>
            <FieldLabel>Name</FieldLabel>
            <Input required value={name} onChange={(e) => setName(e.target.value)} />
          </Field>

          <Field>
            <FieldLabel>Source</FieldLabel>
            <SegmentedControl
              aria-label="Source"
              value={sourceType}
              onValueChange={(v) => v && selectSource(v as SourceType)}
              className="w-full max-[399px]:hidden"
            >
              <SegmentedControlIndicator />
              {SOURCES.map((st) => (
                <SegmentedControlItem key={st} value={st}>
                  {SOURCE_LABEL[st]}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
            <Select
              value={sourceType}
              onValueChange={(v) => v && selectSource(v as SourceType)}
              items={SOURCES.map((st) => ({ value: st, label: SOURCE_LABEL[st] }))}
            >
              <SelectTrigger aria-label="Source" className="w-full justify-between min-[400px]:hidden">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SOURCES.map((st) => (
                  <SelectItem key={st} value={st}>
                    {SOURCE_LABEL[st]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          {sourceType === 'inline' ? (
            <Field>
              <div className="flex items-center justify-between gap-3">
                <FieldLabel>Starter code</FieldLabel>
                <Button type="button" data-variant="ghost" data-size="sm" onClick={() => setShowCode((v) => !v)}>
                  {showCode ? 'Hide code' : 'Edit starter code'}
                </Button>
              </div>
              {showCode && (
                <Textarea
                  rows={8}
                  value={inlineCode}
                  onChange={(e) => setInlineCode(e.target.value)}
                  spellCheck={false}
                  aria-label="server.mjs"
                  className="font-mono text-[13px] leading-relaxed"
                />
              )}
              <FieldDescription>
                A small Node server in <code>server.mjs</code>, built on <code>node:22-alpine</code>.
              </FieldDescription>
            </Field>
          ) : (
            <Field>
              <FieldLabel>
                {sourceType === 'image' ? 'Image' : sourceType === 'git' ? 'Repository URL' : 'Folder path on this machine'}
              </FieldLabel>
              <Input
                required
                value={sourceRef}
                onChange={(e) => setSourceRef(e.target.value)}
                placeholder={
                  sourceType === 'image'
                    ? 'postgres:16-alpine'
                    : sourceType === 'git'
                      ? 'https://github.com/owner/repo'
                      : '/home/you/projects/app'
                }
                className="font-mono"
              />
            </Field>
          )}

          <Field className="max-w-[12rem]">
            <FieldLabel>Container port</FieldLabel>
            <Input
              inputMode="numeric"
              value={internalPort}
              onChange={(e) => setPort(e.target.value.replace(/[^0-9]/g, ''))}
              className="font-mono"
            />
          </Field>

          {kind !== 'database' && (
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
                  color={engineVar(project.gatewayEngine)}
                  title={`${engineName(project.gatewayEngine)} gateway`}
                  detail={`:${project.gatewayPort}/${slug}/`}
                />
                <ChoiceCard
                  value="tailscale-sidecar"
                  selected={exposureMode === 'tailscale-sidecar'}
                  color="var(--color-sidecar)"
                  icon={<Shield className="h-4 w-4 text-sidecar" aria-hidden="true" />}
                  title="Own tailnet address"
                  detail={`${slug}.${project.tailnetDomain}`}
                />
              </RadioGroup>
            </Field>
          )}


          {isAgent && (
            <div className="grid gap-4 rounded-md border border-rule bg-well p-4 sm:grid-cols-2">
              <Field>
                <FieldLabel>Role</FieldLabel>
                <Input value={role} onChange={(e) => setRole(e.target.value)} />
              </Field>
              <Field>
                <FieldLabel>Deployed by</FieldLabel>
                <Input value={deployedBy} onChange={(e) => setDeployedBy(e.target.value)} />
              </Field>
              <label className="flex cursor-pointer items-center justify-between gap-4 sm:col-span-2">
                <span className="text-[14px] text-ink">Let it deploy other agents through TailRail</span>
                <Switch checked={canDeployAgents} onCheckedChange={setCanDeployAgents}>
                  <SwitchThumb />
                </Switch>
              </label>
            </div>
          )}

          {error && <p className="text-[14px] text-bad">{error}</p>}
          </div>

          <div className="flex shrink-0 flex-col gap-3 border-t border-rule bg-sheet px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
            <label className="flex cursor-pointer items-center gap-3 text-[14px] text-ink">
              <Switch checked={startContainer} onCheckedChange={setStartContainer}>
                <SwitchThumb />
              </Switch>
              Build and start now
            </label>
            <div className="flex justify-end gap-2">
              <DialogClose disabled={submitting}>Cancel</DialogClose>
              <Button type="submit" data-variant="solid" disabled={submitting || !name.trim()}>
                {submitting ? 'Adding' : startContainer ? 'Add and deploy' : 'Add service'}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
