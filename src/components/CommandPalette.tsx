import React, { useEffect, useState } from 'react';
import { Bot, Flame, Plus, Search, Server } from 'lucide-react';
import type { GatewayEngine, Service } from '../../shared/types';

interface CommandPaletteProps {
  services: Service[];
  activeEngine: GatewayEngine;
  onClose: () => void;
  onSelectService: (id: string) => void;
  onSwitchEngine: (engine: GatewayEngine) => void;
  onOpenCreate: () => void;
  onNavigateTab: (tab: 'canvas' | 'gateway' | 'mcp') => void;
}

export function CommandPalette({
  services,
  activeEngine,
  onClose,
  onSelectService,
  onSwitchEngine,
  onOpenCreate,
  onNavigateTab,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const actions = [
    {
      id: 'create',
      label: 'Deploy new App, Agent, or Database...',
      icon: <Plus className="h-4 w-4 text-violet-400" />,
      run: () => {
        onClose();
        onOpenCreate();
      },
    },
    {
      id: 'switch-engine',
      label: `Switch Gateway Engine to ${activeEngine === 'nitro' ? 'Nginx' : 'Nitro'}`,
      icon:
        activeEngine === 'nitro' ? (
          <Server className="h-4 w-4 text-emerald-400" />
        ) : (
          <Flame className="h-4 w-4 text-violet-400" />
        ),
      run: () => {
        onClose();
        onSwitchEngine(activeEngine === 'nitro' ? 'nginx' : 'nitro');
      },
    },
    {
      id: 'open-mcp',
      label: 'Open MCP Server & Agent Orchestration Hub',
      icon: <Bot className="h-4 w-4 text-fuchsia-400" />,
      run: () => {
        onClose();
        onNavigateTab('mcp');
      },
    },
    ...services.map((s) => ({
      id: s.id,
      label: `Inspect ${s.name} (${s.kind} • ${s.status})`,
      icon: <Bot className="h-4 w-4 text-zinc-400" />,
      run: () => {
        onClose();
        onNavigateTab('canvas');
        onSelectService(s.id);
      },
    })),
  ].filter((a) => a.label.toLowerCase().includes(query.toLowerCase()));

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/65 pt-24 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-[#302e42] bg-[#15141f] shadow-2xl"
      >
        <div className="flex items-center gap-2.5 border-b border-[#252333] px-4 py-3">
          <Search className="h-4 w-4 text-zinc-500" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to service, switch Nitro/Nginx, or deploy agent..."
            className="w-full bg-transparent text-sm text-white placeholder-zinc-500 focus:outline-none"
          />
          <kbd className="rounded border border-[#2f2d40] bg-[#1d1c28] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
            ESC
          </kbd>
        </div>
        <div className="max-h-72 overflow-y-auto p-2">
          {actions.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={a.run}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-xs text-zinc-200 hover:bg-[#222032]"
            >
              {a.icon}
              <span>{a.label}</span>
            </button>
          ))}
          {actions.length === 0 && (
            <div className="py-6 text-center text-xs text-zinc-500">No matching commands</div>
          )}
        </div>
      </div>
    </div>
  );
}
