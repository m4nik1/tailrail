import React, { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, FileCode2, Flame, Play, Server, Zap } from 'lucide-react';
import { api } from '../api';
import type { GatewayEngine, GeneratedGatewayBundle, Project } from '../../shared/types';

interface GatewayViewProps {
  project: Project;
  gatewayBundle: GeneratedGatewayBundle | null;
  onSwitchEngine: (engine: GatewayEngine) => Promise<void>;
  onDeployGateway: () => Promise<void>;
  busy: boolean;
}

export function GatewayView({
  project,
  gatewayBundle,
  onSwitchEngine,
  onDeployGateway,
  busy,
}: GatewayViewProps) {
  const [previewEngine, setPreviewEngine] = useState<GatewayEngine>(project.gatewayEngine);
  const [previewBundle, setPreviewBundle] = useState<GeneratedGatewayBundle | null>(gatewayBundle);
  const [selectedFile, setSelectedFile] = useState<string>('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setPreviewEngine(project.gatewayEngine);
    setPreviewBundle(gatewayBundle);
  }, [project.gatewayEngine, gatewayBundle]);

  useEffect(() => {
    let cancelled = false;
    api
      .previewGateway(project.id, previewEngine)
      .then((bundle) => {
        if (cancelled) return;
        setPreviewBundle(bundle);
        const files = Object.keys(bundle.files);
        setSelectedFile((prev) => (files.includes(prev) ? prev : bundle.entryFile || files[0] || ''));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [project.id, previewEngine, project.updatedAt]);

  const fileNames = previewBundle ? Object.keys(previewBundle.files) : [];
  const activeFileName = fileNames.includes(selectedFile) ? selectedFile : fileNames[0] || '';
  const activeFileContent = previewBundle && activeFileName ? previewBundle.files[activeFileName] : '';

  const copyFile = () => {
    navigator.clipboard.writeText(activeFileContent).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="mx-auto max-w-6xl space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold text-white">Gateway Engine: Nitro vs Nginx</h1>
            <p className="mt-1 text-sm text-zinc-400">
              Choose how <span className="font-medium text-zinc-200">{project.name}</span> routes tailnet traffic on port{' '}
              <code className="text-violet-300">:{project.gatewayPort}</code>. Switch anytime via UI or MCP tool{' '}
              <code className="text-violet-300">switch_gateway_engine</code>.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onDeployGateway}
            className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {busy
              ? 'Applying...'
              : project.gatewayStatus === 'running'
                ? `Reload ${project.gatewayEngine.toUpperCase()} Container`
                : `Start ${project.gatewayEngine.toUpperCase()} Gateway`}
          </button>
        </div>

        {/* Engine Choice Cards */}
        <div className="grid gap-4 md:grid-cols-2">
          {/* Nitro Card */}
          <div
            onClick={() => setPreviewEngine('nitro')}
            className={`cursor-pointer rounded-2xl border p-5 transition ${
              project.gatewayEngine === 'nitro'
                ? 'border-violet-500 bg-violet-500/10 shadow-[0_0_30px_-12px_rgba(139,92,246,0.45)]'
                : previewEngine === 'nitro'
                  ? 'border-violet-500/50 bg-[#171622]'
                  : 'border-[#2a2838] bg-[#15141e] hover:border-[#3e3b55]'
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-violet-500/40 bg-violet-500/15 text-violet-300">
                  <Flame className="h-5 w-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-semibold text-white">Nitro (UnJS)</h2>
                    {project.gatewayEngine === 'nitro' && (
                      <span className="rounded-full bg-violet-600 px-2 py-0.5 text-[10px] font-semibold uppercase text-white">
                        Active
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-zinc-400">Programmable TypeScript Gateway &amp; Edge Proxy</div>
                </div>
              </div>
              {project.gatewayEngine !== 'nitro' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSwitchEngine('nitro');
                  }}
                  className="rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50"
                >
                  Use Nitro
                </button>
              )}
            </div>
            <ul className="mt-4 space-y-1.5 text-xs text-zinc-300">
              <li className="flex items-center gap-2">
                <Zap className="h-3.5 w-3.5 text-violet-400" />
                Generates <code className="text-violet-300">nitro.config.ts</code> with typed <code>routeRules</code>
              </li>
              <li className="flex items-center gap-2">
                <Zap className="h-3.5 w-3.5 text-violet-400" />
                Built-in H3 middleware for agent lineage headers &amp; telemetry
              </li>
              <li className="flex items-center gap-2">
                <Zap className="h-3.5 w-3.5 text-violet-400" />
                Live <code>/_tailrail/routes</code> discovery endpoint for sibling agents
              </li>
            </ul>
          </div>

          {/* Nginx Card */}
          <div
            onClick={() => setPreviewEngine('nginx')}
            className={`cursor-pointer rounded-2xl border p-5 transition ${
              project.gatewayEngine === 'nginx'
                ? 'border-emerald-500 bg-emerald-500/10 shadow-[0_0_30px_-12px_rgba(16,185,129,0.4)]'
                : previewEngine === 'nginx'
                  ? 'border-emerald-500/50 bg-[#171622]'
                  : 'border-[#2a2838] bg-[#15141e] hover:border-[#3e3b55]'
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-500/40 bg-emerald-500/15 text-emerald-300">
                  <Server className="h-5 w-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-semibold text-white">Nginx</h2>
                    {project.gatewayEngine === 'nginx' && (
                      <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-semibold uppercase text-white">
                        Active
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-zinc-400">Battle-tested High-Throughput Reverse Proxy</div>
                </div>
              </div>
              {project.gatewayEngine !== 'nginx' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSwitchEngine('nginx');
                  }}
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  Use Nginx
                </button>
              )}
            </div>
            <ul className="mt-4 space-y-1.5 text-xs text-zinc-300">
              <li className="flex items-center gap-2">
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                Generates clean <code className="text-emerald-300">nginx.conf</code> with keepalive upstreams
              </li>
              <li className="flex items-center gap-2">
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                MCP &amp; Agent SSE optimized (<code>proxy_buffering off</code>, 1h stream timeout)
              </li>
              <li className="flex items-center gap-2">
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                Minimal memory footprint (~5MB RAM in <code>nginx:alpine</code>)
              </li>
            </ul>
          </div>
        </div>

        {/* Live Config Viewer */}
        <div className="overflow-hidden rounded-2xl border border-[#2a2838] bg-[#14131c]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#242230] bg-[#100f16] px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-2 text-xs font-medium text-zinc-400">
                Previewing <span className="uppercase text-white">{previewEngine}</span> config:
              </span>
              {fileNames.map((fname) => (
                <button
                  key={fname}
                  type="button"
                  onClick={() => setSelectedFile(fname)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-mono text-xs transition ${
                    activeFileName === fname
                      ? 'bg-[#252336] text-white'
                      : 'text-zinc-400 hover:bg-[#1a1924] hover:text-zinc-200'
                  }`}
                >
                  <FileCode2 className="h-3.5 w-3.5" />
                  {fname}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={copyFile}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#2c2a3a] px-2.5 py-1 text-xs text-zinc-300 hover:bg-[#1e1d2a]"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy file'}
            </button>
          </div>
          <pre className="max-h-[420px] overflow-auto bg-[#0b0a0f] p-4 font-mono text-xs leading-relaxed text-zinc-200">
            {activeFileContent}
          </pre>
        </div>

        {/* Routed Services Table */}
        {previewBundle && (
          <div className="overflow-hidden rounded-2xl border border-[#2a2838] bg-[#14131c]">
            <div className="border-b border-[#242230] px-4 py-3 text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Active Gateway Routes ({previewBundle.routes.length})
            </div>
            <div className="divide-y divide-[#22202d]">
              {previewBundle.routes.map((r) => (
                <div key={r.serviceId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                  <div className="flex items-center gap-2.5">
                    <span className="font-semibold text-white">{r.serviceName}</span>
                    <span className="rounded bg-[#222030] px-1.5 py-0.5 text-[10px] uppercase text-zinc-300">
                      {r.kind}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 font-mono text-[11px] text-zinc-400">
                    <span>{r.upstream}</span>
                    <span>→</span>
                    <a
                      href={r.publicUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-violet-300 hover:underline"
                    >
                      {r.publicUrl}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>
              ))}
              {previewBundle.routes.length === 0 && (
                <div className="px-4 py-6 text-center text-xs text-zinc-500">
                  No gateway-routed services yet. Services using Tailscale Sidecar bypass the shared gateway.
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
