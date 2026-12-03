import React, { useMemo, useState } from 'react';
import { Check, ChevronDown, Copy, Play } from 'lucide-react';
import { Button } from '@ui-sdk/react/button';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { Tabs, TabsList, TabsPanel, TabsTab } from '@ui-sdk/react/tabs';
import { api } from '../api';
import type { GatewayEngine, McpAuditEntry, Project, Service, SystemStatus } from '../../shared/types';
import { KIND_LABEL, useCopy, Lamp, PageHead, SectionHead, StatusText } from './ui';

interface McpAgentsViewProps {
  project: Project;
  services: Service[];
  audit: McpAuditEntry[];
  status: SystemStatus | null;
  onRefresh: () => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

interface LineageNode {
  service: Service;
  children: LineageNode[];
}

function buildLineage(agents: Service[]): LineageNode[] {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const byName = new Map(agents.map((a) => [a.name, a]));
  const nodes = new Map<string, LineageNode>(agents.map((a) => [a.id, { service: a, children: [] }]));
  const roots: LineageNode[] = [];
  for (const a of agents) {
    const cfg = a.agentConfig;
    const parent =
      (cfg?.deployedByServiceId && byId.get(cfg.deployedByServiceId)) ||
      (cfg?.deployedByAgentName && byName.get(cfg.deployedByAgentName)) ||
      null;
    if (parent && parent.id !== a.id) nodes.get(parent.id)!.children.push(nodes.get(a.id)!);
    else roots.push(nodes.get(a.id)!);
  }
  return roots;
}

export function McpAgentsView({ project, services, audit, status, onRefresh, onToast }: McpAgentsViewProps) {
  const agents = useMemo(() => services.filter((s) => s.kind === 'agent' || s.kind === 'mcp'), [services]);
  const lineage = useMemo(() => buildLineage(agents), [agents]);

  const [parentAgent, setParentAgent] = useState(agents[0]?.name || 'human');
  const [childName, setChildName] = useState('coder-agent');
  const [childRole, setChildRole] = useState('Writes and ships small services');
  const [engineChoice, setEngineChoice] = useState<GatewayEngine>(project.gatewayEngine);
  const [canDeployAgents, setCanDeployAgents] = useState(true);
  const [startContainer, setStartContainer] = useState(true);
  const [running, setRunning] = useState(false);
  const [lastOutput, setLastOutput] = useState<{ ok: boolean; text: string } | null>(null);

  const mcpUrl = status?.mcpTailscaleUrl || status?.mcpHttpUrl || 'http://127.0.0.1:4242/mcp';
  const workspaceRoot = status?.workspaceRoot || '.';

  const httpSnippet = JSON.stringify({ mcpServers: { tailrail: { type: 'http', url: mcpUrl } } }, null, 2);
  const stdioSnippet = JSON.stringify(
    { mcpServers: { tailrail: { command: 'npx', args: ['tsx', `${workspaceRoot}/server/mcp-stdio.ts`] } } },
    null,
    2,
  );

  const handleDeploy = async (e: React.FormEvent) => {
    e.preventDefault();
    setRunning(true);
    setLastOutput(null);
    try {
      const res = await api.invokeMcpTool(
        'deploy_agent',
        {
          projectId: project.id,
          name: childName.trim(),
          role: childRole.trim(),
          deployedBy: parentAgent,
          canDeployAgents,
          gatewayEngine: engineChoice,
          startContainer,
        },
        parentAgent,
      );
      setLastOutput({ ok: true, text: JSON.stringify(res, null, 2) });
      onToast(res.summary, 'ok');
      onRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLastOutput({ ok: false, text: msg });
      onToast(msg, 'err');
    } finally {
      setRunning(false);
    }
  };

  const callers = ['human', ...agents.map((a) => a.name)];

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[72rem] px-4 pt-8 pb-16 sm:px-8 sm:pt-12">
        <PageHead title="Agents">
          <p>
            Any MCP client on your tailnet can deploy services, switch the gateway and start other agents through
            TailRail. Every call is logged here.
          </p>
        </PageHead>

        <div className="mt-10 grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          <section aria-labelledby="lineage-head" className="min-w-0">
            <SectionHead title={<span id="lineage-head">Lineage</span>}>
              <span className="text-ink-3">{agents.length} {agents.length === 1 ? 'agent' : 'agents'}</span>
            </SectionHead>
            {agents.length === 0 ? (
              <p className="mt-3 text-ink-2">No agents in {project.name} yet. Use Deploy as an agent below, or call <code>deploy_agent</code> from a client.</p>
            ) : (
              <div className="mt-3 rounded-xl border border-rule bg-sheet p-4">
                <LineageList nodes={lineage} depth={0} />
              </div>
            )}
          </section>

            <section aria-labelledby="connect-head" className="min-w-0">
              <SectionHead title={<span id="connect-head">Connect a client</span>} />
              <Tabs defaultValue="http" className="mt-3 min-w-0 overflow-hidden rounded-xl border border-rule bg-sheet">
                <TabsList aria-label="Transport" className="px-2">
                  <TabsTab value="http">Over the tailnet</TabsTab>
                  <TabsTab value="stdio">On this machine</TabsTab>
                </TabsList>
                <TabsPanel value="http">
                  <SnippetBlock
                    intro={
                      <>
                        <p>Streamable HTTP for containers and other machines on the tailnet.</p>
                        <p className="mt-1.5 font-mono text-[13px] text-ink [overflow-wrap:anywhere]">{mcpUrl}</p>
                      </>
                    }
                    code={httpSnippet}
                    copyLabel="Copy HTTP config"
                  />
                </TabsPanel>
                <TabsPanel value="stdio">
                  <SnippetBlock
                    intro={
                      <>
                        For a CLI or editor running here. Same tools, started with{' '}
                        <code>pnpm run mcp:stdio</code>.
                      </>
                    }
                    code={stdioSnippet}
                    copyLabel="Copy stdio config"
                  />
                </TabsPanel>
              </Tabs>
            </section>
        </div>

        <section aria-labelledby="calls-head" className="mt-12">
          <SectionHead title={<span id="calls-head">Tool calls</span>}>
            <span className="text-ink-3">Newest first</span>
          </SectionHead>
          {audit.length === 0 ? (
            <p className="mt-3 text-ink-2">
              No calls yet. Connect a client above, or try <code>deploy_agent</code> below.
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto rounded-xl border border-rule bg-sheet">
              <table className="w-full min-w-[46rem] text-left text-[14px]">
                <thead className="border-b border-rule text-ink-3">
                  <tr>
                    <th scope="col" className="w-24 px-4 py-2.5 font-semibold">Time</th>
                    <th scope="col" className="px-4 py-2.5 font-semibold">Tool</th>
                    <th scope="col" className="px-4 py-2.5 font-semibold">Called by</th>
                    <th scope="col" className="px-4 py-2.5 font-semibold">Result</th>
                    <th scope="col" className="w-20 px-4 py-2.5 text-right font-semibold">Took</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rule">
                  {audit.map((entry) => (
                    <tr key={entry.id}>
                      <td className="px-4 py-2.5 text-ink-3">
                        <time dateTime={entry.createdAt}>
                          {new Date(entry.createdAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
                        </time>
                      </td>
                      <td className="px-4 py-2.5">
                        <span className="flex items-center gap-2">
                          <Lamp status={entry.status === 'ok' ? 'running' : 'failed'} />
                          <span className="font-mono text-[13px] text-ink">{entry.toolName}</span>
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-ink-2">{entry.agentName}</td>
                      <td className={`max-w-[28rem] truncate px-4 py-2.5 ${entry.status === 'ok' ? 'text-ink-2' : 'text-bad'}`} title={entry.resultSummary}>
                        {entry.resultSummary}
                      </td>
                      <td className="px-4 py-2.5 text-right text-ink-3">{entry.durationMs} ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section aria-labelledby="try-head" className="mt-12">
          <Collapsible className="overflow-hidden rounded-xl border border-rule bg-sheet">
            <CollapsibleTrigger className="agent-try-trigger flex w-full items-center justify-between gap-4 px-4 py-4 text-left sm:px-5">
              <span className="min-w-0">
                <span id="try-head" className="block font-display text-[1.125rem] leading-tight font-semibold text-ink">
                  Deploy as an agent
                </span>
                <span className="mt-1 block text-[14px] text-ink-2">
                  Runs the <code>deploy_agent</code> tool as an agent you pick, the same call an MCP client makes.
                </span>
              </span>
              <ChevronDown aria-hidden="true" className="chev h-5 w-5 shrink-0 text-ink-3" />
            </CollapsibleTrigger>
            <CollapsiblePanel>
            <form
              onSubmit={handleDeploy}
              className="flex flex-col gap-4 border-t border-rule p-4 sm:p-5"
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel>Calling agent</FieldLabel>
                  <Select value={parentAgent} onValueChange={(v) => v && setParentAgent(v)} items={callers}>
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {callers.map((c) => (
                        <SelectItem key={c} value={c}>
                          {c}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel>New agent name</FieldLabel>
                  <Input required value={childName} onChange={(e) => setChildName(e.target.value)} />
                </Field>
              </div>
              <Field>
                <FieldLabel>Role</FieldLabel>
                <Input value={childRole} onChange={(e) => setChildRole(e.target.value)} />
              </Field>
              <Field>
                <FieldLabel>Gateway</FieldLabel>
                <SegmentedControl
                  value={engineChoice}
                  onValueChange={(v) => v && setEngineChoice(v as GatewayEngine)}
                  className="w-full sm:w-64"
                >
                  <SegmentedControlIndicator />
                  <SegmentedControlItem value="nitro">Nitro</SegmentedControlItem>
                  <SegmentedControlItem value="nginx">Nginx</SegmentedControlItem>
                </SegmentedControl>
              </Field>
              <div className="flex flex-col gap-3 border-t border-rule pt-4">
                <SwitchRow label="It can deploy agents too" checked={canDeployAgents} onChange={setCanDeployAgents} />
                <SwitchRow label="Start the container now" checked={startContainer} onChange={setStartContainer} />
              </div>
              <div>
                <Button type="submit" data-variant="solid" disabled={running || !childName.trim()}>
                  <Play aria-hidden="true" />
                  {running ? 'Running deploy_agent' : 'Run deploy_agent'}
                </Button>
              </div>
              {lastOutput && (
                <pre
                  className={`max-h-56 overflow-auto rounded-md border bg-well p-3 font-mono text-[13px] ${
                    lastOutput.ok ? 'border-rule text-ink-2' : 'border-bad text-bad'
                  }`}
                >
                  {lastOutput.text}
                </pre>
              )}
            </form>
            </CollapsiblePanel>
          </Collapsible>
        </section>
      </div>
    </div>
  );
}

function SnippetBlock({ intro, code, copyLabel }: { intro: React.ReactNode; code: string; copyLabel: string }) {
  const { state, copy } = useCopy();
  return (
    <div className="min-w-0 p-4">
      <div className="text-[14px] text-ink-2">{intro}</div>
      <div className="mt-3 overflow-hidden rounded-md border border-rule bg-well">
        <div className="flex items-center justify-end gap-2 border-b border-rule px-2 py-1.5">
          <Button data-variant="ghost" data-size="sm" title={copyLabel} onClick={() => void copy("snippet", code)}>
            {state?.ok ? <Check className="text-ok" aria-hidden="true" /> : <Copy aria-hidden="true" />}
            {state?.ok ? 'Copied' : state?.ok === false ? 'Copy failed' : 'Copy config'}
          </Button>
        </div>
        <pre className="max-w-full overflow-x-auto p-3.5 font-mono text-[13px] leading-relaxed text-ink-2">{code}</pre>
      </div>
    </div>
  );
}

function SwitchRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-4 text-[14px] text-ink">
      {label}
      <Switch checked={checked} onCheckedChange={onChange}>
        <SwitchThumb />
      </Switch>
    </label>
  );
}

function LineageList({ nodes, depth }: { nodes: LineageNode[]; depth: number }) {
  return (
    <ul className={depth === 0 ? 'flex flex-col gap-3' : 'mt-3 ml-[5px] flex flex-col gap-3 border-l-[2.5px] border-dotted border-spawn pl-4'}>
      {nodes.map(({ service: a, children }) => (
        <li key={a.id}>
          <div className="flex items-start gap-2.5">
            <span
              aria-hidden="true"
              className="mt-1 h-3 w-3 shrink-0 rounded-full bg-sheet"
              style={{ boxShadow: 'inset 0 0 0 3px var(--color-spawn)' }}
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="font-display text-[0.9375rem] leading-tight font-semibold text-ink">{a.name}</span>
                <StatusText status={a.status} className="text-[13px]" />
              </div>
              <p className="mt-1 text-[14px] leading-snug text-ink-2">{a.agentConfig?.role || KIND_LABEL[a.kind]}</p>
              {a.agentConfig?.canDeployAgents && (
                <p className="mt-1.5 text-[13px] font-semibold text-spawn">Can deploy agents</p>
              )}
            </div>
          </div>
          {children.length > 0 && <LineageList nodes={children} depth={depth + 1} />}
        </li>
      ))}
    </ul>
  );
}

