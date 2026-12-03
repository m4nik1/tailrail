import React from 'react';
import { FolderGit2, Map, Network, Plus, Repeat, Search, Sparkles } from 'lucide-react';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandItemIcon,
  CommandList,
} from '@ui-sdk/react/command';
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from '@ui-sdk/react/dialog';
import type { GatewayEngine, ProjectSummary, Service } from '../../shared/types';
import { engineVar, KindIcon, Lamp } from './ui';

interface CommandPaletteProps {
  open: boolean;
  projects: ProjectSummary[];
  services: Service[];
  activeEngine: GatewayEngine;
  hasProject: boolean;
  onOpenChange: (open: boolean) => void;
  onSelectService: (id: string) => void;
  onOpenProject: (id: string) => void;
  onOpenCreate: () => void;
  onOpenNewProject: () => void;
  onNavigateTab: (tab: 'projects' | 'canvas' | 'gateway' | 'mcp') => void;
}

export function CommandPalette({
  open,
  projects,
  services,
  activeEngine,
  hasProject,
  onOpenChange,
  onSelectService,
  onOpenProject,
  onOpenCreate,
  onOpenNewProject,
  onNavigateTab,
}: CommandPaletteProps) {
  const handleAction = (value: string) => {
    onOpenChange(false);
    if (value === 'new-project') onOpenNewProject();
    else if (value === 'create-service') onOpenCreate();
    else if (value === 'switch-engine') onNavigateTab('gateway');
    else if (value === 'go:projects') onNavigateTab('projects');
    else if (value === 'go:canvas') onNavigateTab('canvas');
    else if (value === 'go:gateway') onNavigateTab('gateway');
    else if (value === 'go:mcp') onNavigateTab('mcp');
    else if (value.startsWith('proj:')) onOpenProject(value.slice(5));
    else if (value.startsWith('svc:')) {
      onNavigateTab('canvas');
      onSelectService(value.slice(4));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogBackdrop />
      <DialogContent className="top-[12vh] mb-auto w-[min(36rem,calc(100vw-2rem))] gap-0 overflow-hidden p-0">
        <DialogTitle className="sr-only">Search TailRail</DialogTitle>
        <Command onAction={handleAction} className="w-full border-0 bg-transparent">
          <div className="flex items-center gap-3 border-b border-rule px-4">
            <Search className="h-4 w-4 shrink-0 text-ink-3" aria-hidden="true" />
            <CommandInput
              aria-label="Search projects, services and actions"
              placeholder="Search projects, services and actions"
              className="h-12 w-full border-0 bg-transparent px-0 text-[15px] shadow-none outline-none"
            />
          </div>
          <CommandEmpty className="px-4 py-10 text-center text-ink-3 empty:hidden">Nothing matches that.</CommandEmpty>
          <CommandList className="max-h-[22rem] overflow-y-auto p-1.5 pb-2">
            <CommandGroup>
              <CommandGroupLabel>Actions</CommandGroupLabel>
              <CommandItem value="new-project" keywords={['github', 'repo', 'image', 'folder', 'create']}>
                <CommandItemIcon>
                  <FolderGit2 aria-hidden="true" />
                </CommandItemIcon>
                New project
              </CommandItem>
              {hasProject && (
                <CommandItem value="create-service" keywords={['deploy', 'agent', 'database', 'app']}>
                  <CommandItemIcon>
                    <Plus aria-hidden="true" />
                  </CommandItemIcon>
                  Add a service
                </CommandItem>
              )}
              {hasProject && (
                <CommandItem value="switch-engine" keywords={['gateway', 'nitro', 'nginx']}>
                  <CommandItemIcon>
                    <Repeat aria-hidden="true" />
                  </CommandItemIcon>
                  Change the gateway engine
                </CommandItem>
              )}
            </CommandGroup>

            <CommandGroup>
              <CommandGroupLabel>Go to</CommandGroupLabel>
              <CommandItem value="go:projects">
                <CommandItemIcon>
                  <FolderGit2 aria-hidden="true" />
                </CommandItemIcon>
                Projects
              </CommandItem>
              {hasProject && (
                <>
                  <CommandItem value="go:canvas" keywords={['map', 'canvas']}>
                    <CommandItemIcon>
                      <Map aria-hidden="true" />
                    </CommandItemIcon>
                    Map
                  </CommandItem>
                  <CommandItem value="go:gateway">
                    <CommandItemIcon>
                      <Network aria-hidden="true" />
                    </CommandItemIcon>
                    Gateway
                  </CommandItem>
                  <CommandItem value="go:mcp" keywords={['mcp', 'agents']}>
                    <CommandItemIcon>
                      <Sparkles aria-hidden="true" />
                    </CommandItemIcon>
                    Agents
                  </CommandItem>
                </>
              )}
            </CommandGroup>

            {projects.length > 0 && (
              <CommandGroup>
                <CommandGroupLabel>Projects</CommandGroupLabel>
                {projects.map((p) => (
                  <CommandItem key={p.id} value={`proj:${p.id}`} keywords={[p.name]}>
                    <CommandItemIcon>
                      <span
                        aria-hidden="true"
                        className="block h-3 w-3 rounded-full"
                        style={{ background: engineVar(p.gatewayEngine) }}
                      />
                    </CommandItemIcon>
                    {p.name}
                  </CommandItem>
                ))}
              </CommandGroup>
            )}

            {services.length > 0 && (
              <CommandGroup>
                <CommandGroupLabel>Services</CommandGroupLabel>
                {services.map((s) => (
                  <CommandItem key={s.id} value={`svc:${s.id}`} keywords={[s.name, s.kind]}>
                    <CommandItemIcon>
                      <KindIcon kind={s.kind} />
                    </CommandItemIcon>
                    <span className="flex-1">{s.name}</span>
                    <Lamp status={s.status} />
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
