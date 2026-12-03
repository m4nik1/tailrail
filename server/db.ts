import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type {
  AgentConfig,
  CanvasEdge,
  Deployment,
  EdgeRelation,
  ExposureMode,
  GatewayEngine,
  GatewayRoute,
  McpAuditEntry,
  Project,
  ProjectType,
  Service,
  ServiceGatewayOverride,
  ServiceKind,
  ServiceStatus,
  SourceType,
} from '../shared/types.js';

const serverDir = path.dirname(fileURLToPath(import.meta.url));
const sourceRoot = path.resolve(serverDir, '..');
export const WORKSPACE_ROOT = fs.existsSync(path.join(sourceRoot, 'package.json'))
  ? sourceRoot
  : path.resolve(sourceRoot, '..');
export const DATA_DIR = path.resolve(process.env.TAILRAIL_DATA_DIR || path.join(WORKSPACE_ROOT, 'data'));
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

const DB_PATH = path.join(DATA_DIR, 'tailrail.db');
const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    environment TEXT NOT NULL DEFAULT 'production',
    gateway_engine TEXT NOT NULL DEFAULT 'nitro',
    gateway_port INTEGER NOT NULL DEFAULT 8080,
    gateway_container_id TEXT,
    gateway_status TEXT NOT NULL DEFAULT 'idle',
    applied_gateway_routes_json TEXT NOT NULL DEFAULT '[]',
    tailnet_domain TEXT NOT NULL DEFAULT 'tailnet.ts.net',
    project_type TEXT NOT NULL DEFAULT 'web-app',
    github_url TEXT,
    github_branch TEXT NOT NULL DEFAULT 'main',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS services (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'app',
    status TEXT NOT NULL DEFAULT 'idle',
    source_type TEXT NOT NULL DEFAULT 'image',
    source_ref TEXT NOT NULL DEFAULT '',
    git_branch TEXT,
    inline_files_json TEXT,
    internal_port INTEGER NOT NULL DEFAULT 3000,
    host_port INTEGER,
    runtime_port INTEGER,
    gateway_engine TEXT NOT NULL DEFAULT 'inherit',
    exposure_mode TEXT NOT NULL DEFAULT 'gateway',
    tailscale_hostname TEXT NOT NULL DEFAULT '',
    public_url TEXT NOT NULL DEFAULT '',
    env_json TEXT NOT NULL DEFAULT '{}',
    agent_config_json TEXT,
    container_id TEXT,
    sidecar_container_id TEXT,
    pos_x REAL NOT NULL DEFAULT 100,
    pos_y REAL NOT NULL DEFAULT 100,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(project_id, slug)
  );

  CREATE TABLE IF NOT EXISTS deployments (
    id TEXT PRIMARY KEY,
    service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    triggered_by TEXT NOT NULL,
    gateway_engine TEXT NOT NULL,
    commit_or_tag TEXT NOT NULL DEFAULT 'latest',
    logs TEXT NOT NULL DEFAULT '',
    started_at TEXT NOT NULL,
    finished_at TEXT
  );

  CREATE TABLE IF NOT EXISTS edges (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    source_service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
    target_service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
    relation TEXT NOT NULL DEFAULT 'connects_to'
  );

  CREATE TABLE IF NOT EXISTS mcp_audit (
    id TEXT PRIMARY KEY,
    agent_name TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    args_json TEXT NOT NULL DEFAULT '{}',
    result_summary TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'ok',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS realtime_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_json TEXT NOT NULL
  );
`);

// Idempotent migrations for databases created before a column existed.
const migrations: Array<[table: 'projects' | 'services', column: string, definition: string]> = [
  ['services', 'runtime_port', 'INTEGER'],
  ['services', 'git_branch', 'TEXT'],
  ['projects', 'project_type', "TEXT NOT NULL DEFAULT 'web-app'"],
  ['projects', 'github_url', 'TEXT'],
  ['projects', 'github_branch', "TEXT NOT NULL DEFAULT 'main'"],
  ['projects', 'applied_gateway_routes_json', "TEXT NOT NULL DEFAULT '[]'"],
];
const hasColumn = (table: string, column: string) =>
  db.prepare(`PRAGMA table_info(${table})`).all().some((row) => row.name === column);
if (migrations.some(([table, column]) => !hasColumn(table, column))) {
  transaction(() => {
    for (const [table, column, definition] of migrations) {
      if (!hasColumn(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  });
}

const PROJECT_TYPES: readonly ProjectType[] = ['web-app', 'api-service', 'ai-agent', 'mcp-server', 'static-site', 'custom-docker'];
function toProjectType(value: unknown): ProjectType {
  return PROJECT_TYPES.includes(value as ProjectType) ? (value as ProjectType) : 'web-app';
}

export type StoredService = Service & { runtimePort: number | null };

function transaction<T>(run: () => T): T {
  if (db.isTransaction) return run();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40).replace(/-+$/, '') || 'service'
  );
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function mapProject(row: Record<string, unknown>): Project {
  return {
    id: String(row.id),
    name: String(row.name),
    slug: String(row.slug),
    description: String(row.description ?? ''),
    environment: (row.environment === 'staging' ? 'staging' : 'production'),
    gatewayEngine: row.gateway_engine === 'nginx' ? 'nginx' : 'nitro',
    gatewayPort: Number(row.gateway_port ?? 8080),
    gatewayContainerId: row.gateway_container_id ? String(row.gateway_container_id) : null,
    gatewayStatus: (row.gateway_status as ServiceStatus) || 'idle',
    appliedGatewayRoutes: row.applied_gateway_routes_json
      ? (JSON.parse(String(row.applied_gateway_routes_json)) as GatewayRoute[])
      : [],
    tailnetDomain: String(row.tailnet_domain ?? 'tailnet.ts.net'),
    projectType: toProjectType(row.project_type),
    githubUrl: row.github_url ? String(row.github_url) : null,
    githubBranch: row.github_branch ? String(row.github_branch) : 'main',
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapService(row: Record<string, unknown>): StoredService {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    name: String(row.name),
    slug: String(row.slug),
    kind: (row.kind as ServiceKind) || 'app',
    status: (row.status as ServiceStatus) || 'idle',
    sourceType: (row.source_type as SourceType) || 'image',
    sourceRef: String(row.source_ref ?? ''),
    gitBranch: row.git_branch ? String(row.git_branch) : null,
    inlineFiles: row.inline_files_json ? JSON.parse(String(row.inline_files_json)) : null,
    internalPort: Number(row.internal_port ?? 3000),
    hostPort: row.host_port != null ? Number(row.host_port) : null,
    runtimePort: row.runtime_port != null ? Number(row.runtime_port) : null,
    gatewayEngine: (row.gateway_engine as ServiceGatewayOverride) || 'inherit',
    exposureMode: (row.exposure_mode as ExposureMode) || 'gateway',
    tailscaleHostname: String(row.tailscale_hostname ?? ''),
    publicUrl: String(row.public_url ?? ''),
    env: row.env_json ? JSON.parse(String(row.env_json)) : {},
    agentConfig: row.agent_config_json ? JSON.parse(String(row.agent_config_json)) : null,
    containerId: row.container_id ? String(row.container_id) : null,
    sidecarContainerId: row.sidecar_container_id ? String(row.sidecar_container_id) : null,
    posX: Number(row.pos_x ?? 120),
    posY: Number(row.pos_y ?? 120),
    lastError: row.last_error ? String(row.last_error) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapDeployment(row: Record<string, unknown>): Deployment {
  return {
    id: String(row.id),
    serviceId: String(row.service_id),
    status: row.status as Deployment['status'],
    triggeredBy: String(row.triggered_by),
    gatewayEngine: row.gateway_engine === 'nginx' ? 'nginx' : 'nitro',
    commitOrTag: String(row.commit_or_tag ?? 'latest'),
    logs: String(row.logs ?? ''),
    startedAt: String(row.started_at),
    finishedAt: row.finished_at ? String(row.finished_at) : null,
  };
}

function mapEdge(row: Record<string, unknown>): CanvasEdge {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    sourceServiceId: String(row.source_service_id),
    targetServiceId: String(row.target_service_id),
    relation: (row.relation as EdgeRelation) || 'connects_to',
  };
}

function mapAudit(row: Record<string, unknown>): McpAuditEntry {
  return {
    id: String(row.id),
    agentName: String(row.agent_name),
    toolName: String(row.tool_name),
    args: row.args_json ? JSON.parse(String(row.args_json)) : {},
    resultSummary: String(row.result_summary ?? ''),
    status: row.status === 'error' ? 'error' : 'ok',
    durationMs: Number(row.duration_ms ?? 0),
    createdAt: String(row.created_at),
  };
}

export const store = {
  listProjects(): Project[] {
    const rows = db.prepare('SELECT * FROM projects ORDER BY created_at ASC').all() as Record<string, unknown>[];
    return rows.map(mapProject);
  },

  getProject(idOrSlug: string): Project | null {
    const row = db
      .prepare('SELECT * FROM projects WHERE id = ? OR slug = ?')
      .get(idOrSlug, idOrSlug) as Record<string, unknown> | undefined;
    return row ? mapProject(row) : null;
  },

  createProject(input: {
    name: string;
    description?: string;
    environment?: 'production' | 'staging';
    gatewayEngine?: GatewayEngine;
    tailnetDomain?: string;
    projectType?: ProjectType;
    githubUrl?: string | null;
    githubBranch?: string | null;
  }): Project {
    return transaction(() => {
      const now = new Date().toISOString();
      const id = newId('proj');
      const baseSlug = slugify(input.name);
      let slug = baseSlug;
      let suffix = 2;
      while (db.prepare('SELECT 1 FROM projects WHERE slug = ?').get(slug)) {
        slug = `${baseSlug}-${suffix++}`;
      }

      const existingPorts = (
        db.prepare('SELECT gateway_port FROM projects UNION SELECT host_port FROM services WHERE host_port IS NOT NULL UNION SELECT gateway_port FROM projects').all() as Array<{ gateway_port: number }>
      ).map((r) => r.gateway_port);
      let gatewayPort = 8080;
      while (existingPorts.includes(gatewayPort)) gatewayPort++;
      if (gatewayPort > 65535) throw new Error('No gateway ports available');

      db.prepare(
        `INSERT INTO projects (id, name, slug, description, environment, gateway_engine, gateway_port, tailnet_domain,
           project_type, github_url, github_branch, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.name,
        slug,
        input.description ?? '',
        input.environment ?? 'production',
        input.gatewayEngine ?? 'nitro',
        gatewayPort,
        input.tailnetDomain ?? 'tailnet.ts.net',
        input.projectType ?? 'web-app',
        input.githubUrl || null,
        input.githubBranch || 'main',
        now,
        now,
      );

      return this.getProject(id)!;
    });
  },

  updateProject(
    id: string,
    patch: Partial<
      Pick<
        Project,
        | 'name' | 'description' | 'environment' | 'gatewayEngine' | 'gatewayPort' | 'gatewayContainerId' | 'gatewayStatus'
        | 'appliedGatewayRoutes' | 'tailnetDomain' | 'projectType' | 'githubUrl' | 'githubBranch'
      >
    >,
  ): Project | null {
    const existing = this.getProject(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE projects SET
         name = ?,
         description = ?,
         environment = ?,
         gateway_engine = ?,
         gateway_port = ?,
         gateway_container_id = ?,
         gateway_status = ?,
         applied_gateway_routes_json = ?,
         tailnet_domain = ?,
         project_type = ?,
         github_url = ?,
         github_branch = ?,
         updated_at = ?
       WHERE id = ?`,
    ).run(
      patch.name ?? existing.name,
      patch.description ?? existing.description,
      patch.environment ?? existing.environment,
      patch.gatewayEngine ?? existing.gatewayEngine,
      patch.gatewayPort ?? existing.gatewayPort,
      patch.gatewayContainerId !== undefined ? patch.gatewayContainerId : existing.gatewayContainerId,
      patch.gatewayStatus ?? existing.gatewayStatus,
      JSON.stringify(patch.appliedGatewayRoutes ?? existing.appliedGatewayRoutes),
      patch.tailnetDomain ?? existing.tailnetDomain,
      patch.projectType ?? existing.projectType,
      patch.githubUrl !== undefined ? patch.githubUrl || null : existing.githubUrl,
      patch.githubBranch || existing.githubBranch,
      now,
      existing.id,
    );
    return this.getProject(existing.id);
  },

  deleteProject(id: string): boolean {
    // Services, deployments and edges cascade through their foreign keys.
    const info = db.prepare('DELETE FROM projects WHERE id = ?').run(id);
    return Number(info.changes) > 0;
  },

  listServices(projectId?: string): StoredService[] {
    const rows = projectId
      ? (db.prepare('SELECT * FROM services WHERE project_id = ? ORDER BY created_at ASC').all(projectId) as Record<string, unknown>[])
      : (db.prepare('SELECT * FROM services ORDER BY created_at ASC').all() as Record<string, unknown>[]);
    return rows.map(mapService);
  },

  getService(idOrSlug: string, projectId?: string): StoredService | null {
    const row = projectId
      ? (db
          .prepare('SELECT * FROM services WHERE (id = ? OR slug = ?) AND project_id = ?')
          .get(idOrSlug, idOrSlug, projectId) as Record<string, unknown> | undefined)
      : (db
          .prepare('SELECT * FROM services WHERE id = ? OR slug = ? LIMIT 1')
          .get(idOrSlug, idOrSlug) as Record<string, unknown> | undefined);
    return row ? mapService(row) : null;
  },

  allocateHostPort(): number {
    const used = new Set(
      (db.prepare('SELECT host_port FROM services WHERE host_port IS NOT NULL UNION SELECT gateway_port FROM projects').all() as Array<{ host_port: number }>).map(
        (r) => r.host_port,
      ),
    );
    let port = 18100;
    while (used.has(port)) port++;
    if (port > 65535) throw new Error('No service ports available');
    return port;
  },

  createService(input: {
    projectId: string;
    name: string;
    kind: ServiceKind;
    sourceType: SourceType;
    sourceRef: string;
    gitBranch?: string | null;
    inlineFiles?: Record<string, string> | null;
    internalPort?: number;
    hostPort?: number | null;
    gatewayEngine?: ServiceGatewayOverride;
    exposureMode?: ExposureMode;
    tailscaleHostname?: string;
    publicUrl?: string;
    env?: Record<string, string>;
    agentConfig?: AgentConfig | null;
    status?: ServiceStatus;
    posX?: number;
    posY?: number;
  }): StoredService {
    return transaction(() => {
      const now = new Date().toISOString();
      const id = newId('svc');
      const baseSlug = slugify(input.name);
      let slug = baseSlug;
      let suffix = 2;
      while (db.prepare('SELECT 1 FROM services WHERE project_id = ? AND slug = ?').get(input.projectId, slug)) {
        slug = `${baseSlug}-${suffix++}`;
      }

      const existingCount = this.listServices(input.projectId).length;
      const defaultX = 430 + (existingCount % 3) * 340;
      const defaultY = 80 + Math.floor(existingCount / 3) * 210;

      const hostPort = input.hostPort !== undefined ? input.hostPort : this.allocateHostPort();
      const tailscaleHostname = input.tailscaleHostname || slug;

      db.prepare(
        `INSERT INTO services (
           id, project_id, name, slug, kind, status, source_type, source_ref, git_branch, inline_files_json,
           internal_port, host_port, gateway_engine, exposure_mode, tailscale_hostname, public_url,
           env_json, agent_config_json, pos_x, pos_y, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.projectId,
        input.name,
        slug,
        input.kind,
        input.status ?? 'idle',
        input.sourceType,
        input.sourceRef,
        input.gitBranch || null,
        input.inlineFiles ? JSON.stringify(input.inlineFiles) : null,
        input.internalPort ?? 3000,
        hostPort,
        input.gatewayEngine ?? 'inherit',
        input.exposureMode ?? 'gateway',
        tailscaleHostname,
        input.publicUrl ?? '',
        JSON.stringify(input.env ?? {}),
        input.agentConfig ? JSON.stringify(input.agentConfig) : null,
        input.posX ?? defaultX,
        input.posY ?? defaultY,
        now,
        now,
      );

      return this.getService(id)!;
    });
  },

  updateService(
    id: string,
    patch: Partial<
      Omit<StoredService, 'id' | 'projectId' | 'createdAt' | 'updatedAt'>
    >,
  ): StoredService | null {
    const existing = this.getService(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE services SET
         name = ?,
         slug = ?,
         kind = ?,
         status = ?,
         source_type = ?,
         source_ref = ?,
         git_branch = ?,
         inline_files_json = ?,
         internal_port = ?,
         host_port = ?,
         runtime_port = ?,
         gateway_engine = ?,
         exposure_mode = ?,
         tailscale_hostname = ?,
         public_url = ?,
         env_json = ?,
         agent_config_json = ?,
         container_id = ?,
         sidecar_container_id = ?,
         pos_x = ?,
         pos_y = ?,
         last_error = ?,
         updated_at = ?
       WHERE id = ?`,
    ).run(
      patch.name ?? existing.name,
      patch.slug ?? existing.slug,
      patch.kind ?? existing.kind,
      patch.status ?? existing.status,
      patch.sourceType ?? existing.sourceType,
      patch.sourceRef ?? existing.sourceRef,
      patch.gitBranch !== undefined ? patch.gitBranch || null : existing.gitBranch ?? null,
      patch.inlineFiles !== undefined
        ? patch.inlineFiles
          ? JSON.stringify(patch.inlineFiles)
          : null
        : existing.inlineFiles
          ? JSON.stringify(existing.inlineFiles)
          : null,
      patch.internalPort ?? existing.internalPort,
      patch.hostPort !== undefined ? patch.hostPort : existing.hostPort,
      patch.runtimePort !== undefined ? patch.runtimePort : existing.runtimePort,
      patch.gatewayEngine ?? existing.gatewayEngine,
      patch.exposureMode ?? existing.exposureMode,
      patch.tailscaleHostname ?? existing.tailscaleHostname,
      patch.publicUrl ?? existing.publicUrl,
      JSON.stringify(patch.env ?? existing.env),
      patch.agentConfig !== undefined
        ? patch.agentConfig
          ? JSON.stringify(patch.agentConfig)
          : null
        : existing.agentConfig
          ? JSON.stringify(existing.agentConfig)
          : null,
      patch.containerId !== undefined ? patch.containerId : existing.containerId,
      patch.sidecarContainerId !== undefined ? patch.sidecarContainerId : existing.sidecarContainerId,
      patch.posX ?? existing.posX,
      patch.posY ?? existing.posY,
      patch.lastError !== undefined ? patch.lastError : existing.lastError,
      now,
      existing.id,
    );
    return this.getService(existing.id);
  },

  deleteService(id: string): boolean {
    const info = db.prepare('DELETE FROM services WHERE id = ?').run(id);
    return Number(info.changes) > 0;
  },

  listDeployments(serviceId: string): Deployment[] {
    const rows = db
      .prepare('SELECT * FROM deployments WHERE service_id = ? ORDER BY rowid DESC LIMIT 25')
      .all(serviceId) as Record<string, unknown>[];
    return rows.map(mapDeployment);
  },

  createDeployment(input: {
    serviceId: string;
    status: Deployment['status'];
    triggeredBy: string;
    gatewayEngine: GatewayEngine;
    commitOrTag?: string;
    logs?: string;
  }): Deployment {
    const id = newId('dep');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO deployments (id, service_id, status, triggered_by, gateway_engine, commit_or_tag, logs, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.serviceId,
      input.status,
      input.triggeredBy,
      input.gatewayEngine,
      input.commitOrTag ?? 'latest',
      input.logs ?? '',
      now,
    );
    const row = db.prepare('SELECT * FROM deployments WHERE id = ?').get(id) as Record<string, unknown>;
    return mapDeployment(row);
  },

  updateDeployment(
    id: string,
    patch: Partial<Pick<Deployment, 'status' | 'logs' | 'finishedAt'>>,
  ): Deployment | null {
    const row = db.prepare('SELECT * FROM deployments WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const existing = mapDeployment(row);
    db.prepare(
      `UPDATE deployments SET status = ?, logs = ?, finished_at = ? WHERE id = ?`,
    ).run(
      patch.status ?? existing.status,
      patch.logs ?? existing.logs,
      patch.finishedAt !== undefined ? patch.finishedAt : existing.finishedAt,
      id,
    );
    const updated = db.prepare('SELECT * FROM deployments WHERE id = ?').get(id) as Record<string, unknown>;
    return mapDeployment(updated);
  },

  failInterruptedDeployments(projectId: string) {
    db.prepare(`UPDATE deployments SET status = 'failed', finished_at = ?,
      logs = logs || char(10) || '[tailrail] Deployment interrupted by server shutdown'
      WHERE service_id IN (SELECT id FROM services WHERE project_id = ?)
      AND status IN ('queued', 'building', 'deploying')`).run(new Date().toISOString(), projectId);
  },

  setDeploymentParent(projectId: string, childId: string, parentId: string | null) {
    db.prepare(`DELETE FROM edges WHERE project_id = ? AND target_service_id = ?
      AND relation = 'deployed_by' AND (? IS NULL OR source_service_id != ?)`)
      .run(projectId, childId, parentId, parentId);
    if (parentId) this.ensureEdge(projectId, parentId, childId, 'deployed_by');
  },

  listEdges(projectId: string): CanvasEdge[] {
    const rows = db.prepare('SELECT * FROM edges WHERE project_id = ?').all(projectId) as Record<string, unknown>[];
    return rows.map(mapEdge);
  },

  ensureEdge(projectId: string, sourceServiceId: string, targetServiceId: string, relation: EdgeRelation): CanvasEdge {
    const existing = db
      .prepare(
        'SELECT * FROM edges WHERE project_id = ? AND source_service_id = ? AND target_service_id = ? AND relation = ?',
      )
      .get(projectId, sourceServiceId, targetServiceId, relation) as Record<string, unknown> | undefined;
    if (existing) return mapEdge(existing);
    const id = newId('edge');
    db.prepare(
      'INSERT INTO edges (id, project_id, source_service_id, target_service_id, relation) VALUES (?, ?, ?, ?, ?)',
    ).run(id, projectId, sourceServiceId, targetServiceId, relation);
    const row = db.prepare('SELECT * FROM edges WHERE id = ?').get(id) as Record<string, unknown>;
    return mapEdge(row);
  },

  logMcpCall(input: {
    agentName: string;
    toolName: string;
    args: Record<string, unknown>;
    resultSummary: string;
    status: 'ok' | 'error';
    durationMs: number;
  }): McpAuditEntry {
    const id = newId('mcp');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO mcp_audit (id, agent_name, tool_name, args_json, result_summary, status, duration_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.agentName,
      input.toolName,
      JSON.stringify(input.args),
      input.resultSummary,
      input.status,
      input.durationMs,
      now,
    );
    const row = db.prepare('SELECT * FROM mcp_audit WHERE id = ?').get(id) as Record<string, unknown>;
    return mapAudit(row);
  },

  listMcpAudit(limit = 50): McpAuditEntry[] {
    const rows = db
      .prepare('SELECT * FROM mcp_audit ORDER BY rowid DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[];
    return rows.map(mapAudit);
  },
};

export function seedDefaultProjectIfEmpty(tailnetDomain: string, tailscaleIp: string) {
  transaction(() => seedProject(tailnetDomain, tailscaleIp));
}

export function writeRealtimeEvent(event: string) {
  const id = Number(db.prepare('INSERT INTO realtime_events (event_json) VALUES (?)').run(event).lastInsertRowid);
  if (id % 100 === 0) db.prepare('DELETE FROM realtime_events WHERE id <= ?').run(id - 1000);
}

export function latestRealtimeEventId(): number {
  const row = db.prepare('SELECT coalesce(max(id), 0) AS id FROM realtime_events').get();
  return Number(row?.id);
}

export function readRealtimeEvents(after: number) {
  return db.prepare('SELECT id, event_json FROM realtime_events WHERE id > ? ORDER BY id').all(after);
}

function seedProject(tailnetDomain: string, tailscaleIp: string) {
  if (store.listProjects().length > 0) return;

  const project = store.createProject({
    name: 'vibe-tailnet',
    description: 'Self-hosted vibe-coded apps & autonomous agents over Tailscale',
    environment: 'production',
    gatewayEngine: 'nitro',
    tailnetDomain,
  });

  const baseHost = tailscaleIp.includes(':') ? `[${tailscaleIp}]` : tailscaleIp || '127.0.0.1';

  const orchestrator = store.createService({
    projectId: project.id,
    name: 'orchestrator-agent',
    kind: 'agent',
    sourceType: 'inline',
    sourceRef: 'inline://orchestrator-agent',
    inlineFiles: {
      'server.mjs': `import http from 'node:http';
const port = Number(process.env.PORT || 3000);
http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({
    agent: 'orchestrator-agent',
    role: 'Coordinates sub-agents via TailRail MCP',
    mcpUrl: process.env.TAILRAIL_MCP_URL || null,
    engine: process.env.TAILRAIL_GATEWAY_ENGINE || 'nitro',
    time: new Date().toISOString()
  }, null, 2));
}).listen(port, '0.0.0.0', () => console.log('orchestrator-agent listening on :' + port));
`,
      Dockerfile: `FROM node:22-alpine
WORKDIR /app
COPY server.mjs .
EXPOSE 3000
CMD ["node", "server.mjs"]
`,
    },
    internalPort: 3000,
    exposureMode: 'gateway',
    publicUrl: `http://${baseHost}:${project.gatewayPort}/orchestrator-agent/`,
    env: {
      AGENT_ROLE: 'orchestrator',
      LOG_LEVEL: 'info',
    },
    agentConfig: {
      role: 'Root Orchestrator — spawns worker agents via TailRail MCP',
      model: 'claude-sonnet / gemini-pro',
      mcpEndpointPath: '/mcp',
      canDeployAgents: true,
      deployedByAgentName: 'human',
      mcpServers: ['tailrail-mcp'],
    },
    status: 'idle',
    posX: 430,
    posY: 80,
  });

  const workerAgent = store.createService({
    projectId: project.id,
    name: 'research-agent',
    kind: 'agent',
    sourceType: 'inline',
    sourceRef: 'inline://research-agent',
    inlineFiles: {
      'server.mjs': `import http from 'node:http';
const port = Number(process.env.PORT || 3000);
http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({
    agent: 'research-agent',
    deployedBy: process.env.TAILRAIL_PARENT_AGENT || 'orchestrator-agent',
    status: 'ready',
    time: new Date().toISOString()
  }, null, 2));
}).listen(port, '0.0.0.0', () => console.log('research-agent listening on :' + port));
`,
      Dockerfile: `FROM node:22-alpine
WORKDIR /app
COPY server.mjs .
EXPOSE 3000
CMD ["node", "server.mjs"]
`,
    },
    internalPort: 3000,
    exposureMode: 'gateway',
    publicUrl: `http://${baseHost}:${project.gatewayPort}/research-agent/`,
    env: {
      AGENT_ROLE: 'researcher',
    },
    agentConfig: {
      role: 'Sub-agent deployed by orchestrator-agent for web & repo tasks',
      model: 'flash-worker',
      mcpEndpointPath: '/mcp',
      canDeployAgents: false,
      deployedByServiceId: orchestrator.id,
      deployedByAgentName: orchestrator.name,
      mcpServers: ['tailrail-mcp'],
    },
    status: 'idle',
    posX: 790,
    posY: 80,
  });

  const vibeApp = store.createService({
    projectId: project.id,
    name: 'vibe-dashboard',
    kind: 'app',
    sourceType: 'inline',
    sourceRef: 'inline://vibe-dashboard',
    inlineFiles: {
      'server.mjs': `import http from 'node:http';
const port = Number(process.env.PORT || 3000);
http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end('<h1>Vibe Dashboard on TailRail</h1><p>Routed via ' + (process.env.TAILRAIL_GATEWAY_ENGINE || 'nitro') + '</p>');
}).listen(port, '0.0.0.0', () => console.log('vibe-dashboard listening on :' + port));
`,
      Dockerfile: `FROM node:22-alpine
WORKDIR /app
COPY server.mjs .
EXPOSE 3000
CMD ["node", "server.mjs"]
`,
    },
    internalPort: 3000,
    exposureMode: 'gateway',
    publicUrl: `http://${baseHost}:${project.gatewayPort}/vibe-dashboard/`,
    env: {
      NODE_ENV: 'production',
    },
    status: 'idle',
    posX: 430,
    posY: 295,
  });

  const dbSvc = store.createService({
    projectId: project.id,
    name: 'postgres-memory',
    kind: 'database',
    sourceType: 'image',
    sourceRef: 'postgres:16-alpine',
    internalPort: 5432,
    exposureMode: 'gateway',
    publicUrl: `postgres://${baseHost}:${18103}/tailrail`,
    env: {
      POSTGRES_USER: 'tailrail',
      POSTGRES_PASSWORD: 'change-me-on-tailnet',
      POSTGRES_DB: 'agent_memory',
    },
    status: 'idle',
    posX: 790,
    posY: 295,
  });

  store.ensureEdge(project.id, orchestrator.id, workerAgent.id, 'deployed_by');
  store.ensureEdge(project.id, orchestrator.id, dbSvc.id, 'connects_to');
  store.ensureEdge(project.id, vibeApp.id, dbSvc.id, 'connects_to');
}
