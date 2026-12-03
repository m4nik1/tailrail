import type { GitHubInspectResult, ProjectType, ServiceKind } from '../shared/types.js';

export interface ParsedRepoUrl {
  /** Clone URL: canonical `https://github.com/owner/repo` for GitHub, the trimmed input otherwise. */
  repoUrl: string;
  owner: string;
  repo: string;
  host: string;
  isGitHub: boolean;
}

const segment = /^[A-Za-z0-9_.-]{1,100}$/;

function clean(part: string | undefined) {
  const value = (part ?? '').replace(/\.git$/i, '');
  return segment.test(value) && value !== '.' && value !== '..' ? value : null;
}

/**
 * Parses GitHub shorthands (`owner/repo`, `github.com/owner/repo`, `git@github.com:owner/repo.git`,
 * `https://github.com/owner/repo[.git][/tree/branch]`) and generic HTTP(S)/SSH Git URLs.
 * Returns null when the input is not a recognizable repository URL.
 */
export function parseRepoUrl(raw: string): ParsedRepoUrl | null {
  const input = raw.trim();
  if (!input || input.length > 1024 || /[\s\x00-\x1f\x7f]/.test(input)) return null;

  const github = (owner?: string, repo?: string, ssh = false): ParsedRepoUrl | null => {
    const o = clean(owner);
    const r = clean(repo);
    if (!o || !r) return null;
    // SSH forms stay SSH so private repositories keep using the host's deploy keys.
    const repoUrl = ssh ? `git@github.com:${o}/${r}.git` : `https://github.com/${o}/${r}`;
    return { repoUrl, owner: o, repo: r, host: 'github.com', isGitHub: true };
  };

  // owner/repo shorthand
  // (GitHub owners never contain dots, so `host.tld/path` is not mistaken for a shorthand.)
  let match = /^([A-Za-z0-9_-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(input);
  if (match) return github(match[1], match[2]);

  // scp-like SSH: git@host:owner/repo(.git)
  match = /^([A-Za-z0-9_.-]+)@([A-Za-z0-9.-]+):\/?(.+?)\/?$/.exec(input);
  if (match) {
    const [, , host, repoPath] = match;
    const parts = repoPath.split('/');
    if (host.toLowerCase() === 'github.com') return github(parts[0], parts[1], true);
    const owner = clean(parts[parts.length - 2]);
    const repo = clean(parts[parts.length - 1]);
    return owner && repo ? { repoUrl: input, owner, repo, host: host.toLowerCase(), isGitHub: false } : null;
  }

  // github.com/owner/repo without a scheme
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input
    : /^(?:www\.)?github\.com\//i.test(input) ? `https://${input}` : null;
  if (!withScheme) return null;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (!['http:', 'https:', 'ssh:', 'git:'].includes(url.protocol)) return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const parts = url.pathname.split('/').filter(Boolean);
  if (host === 'github.com') return github(parts[0], parts[1], url.protocol === 'ssh:');
  if (parts.length < 2) return null;
  const owner = clean(parts[parts.length - 2]);
  const repo = clean(parts[parts.length - 1]);
  return owner && repo ? { repoUrl: input, owner, repo, host, isGitHub: false } : null;
}

/**
 * Returns a clean clone URL or null when the input is not a repository URL. GitHub HTTPS forms and shorthands
 * become `https://github.com/owner/repo`; GitHub SSH forms become `git@github.com:owner/repo.git`.
 */
export function normalizeGitHubUrl(raw: string): string | null {
  return parseRepoUrl(raw)?.repoUrl ?? null;
}

class InspectInputError extends Error {
  readonly status = 400;
}

interface RepoFile {
  name: string;
  type: string;
  size: number;
}

const API = 'https://api.github.com';

function headers(accept = 'application/vnd.github+json'): Record<string, string> {
  const result: Record<string, string> = {
    'User-Agent': 'TailRail',
    Accept: accept,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (process.env.GITHUB_TOKEN) result.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return result;
}

class GitHubApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function githubJson<T>(apiPath: string): Promise<T> {
  const res = await fetch(`${API}${apiPath}`, { headers: headers(), signal: AbortSignal.timeout(5000) });
  if (!res.ok) {
    const remaining = res.headers.get('x-ratelimit-remaining');
    const reason = (res.status === 403 || res.status === 429) && remaining === '0' ? 'rate-limited' : `HTTP ${res.status}`;
    throw new GitHubApiError(res.status, reason);
  }
  return (await res.json()) as T;
}

async function githubRaw(owner: string, repo: string, file: string, ref: string): Promise<string | null> {
  try {
    const res = await fetch(`${API}/repos/${owner}/${repo}/contents/${encodeURIComponent(file)}?ref=${encodeURIComponent(ref)}`, {
      headers: headers('application/vnd.github.raw+json'),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const body = await res.text();
    return body.length > 256 * 1024 ? null : body;
  } catch {
    return null;
  }
}

function suggestName(repo: string) {
  return repo.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'service';
}

const has = (deps: Record<string, unknown>, ...names: string[]) => names.some((dep) => dep in deps);
const AI_NODE_DEPS = ['@anthropic-ai/sdk', 'openai', 'langchain', '@langchain/core', 'ai', 'llamaindex', '@mastra/core',
  '@google/generative-ai', '@google/genai', '@openai/agents', '@anthropic-ai/claude-agent-sdk'];
const AI_PY_DEPS = ['anthropic', 'openai', 'langchain', 'langgraph', 'llama-index', 'llama_index', 'crewai', 'autogen',
  'pydantic-ai', 'pydantic_ai', 'google-generativeai', 'google-genai', 'claude-agent-sdk', 'openai-agents'];

interface Detection {
  detectedType: ProjectType;
  detectedRuntime: string;
  suggestedPort: number;
  suggestedKind: ServiceKind;
}

function kindFor(type: ProjectType): ServiceKind {
  return type === 'ai-agent' ? 'agent' : type === 'mcp-server' ? 'mcp' : 'app';
}

function detectNode(pkgText: string | null, names: Set<string>): Detection {
  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; scripts?: Record<string, string> } = {};
  try {
    pkg = pkgText ? JSON.parse(pkgText) : {};
  } catch {
    // Unparseable manifests still count as Node projects.
  }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const pm = names.has('pnpm-lock.yaml') ? 'pnpm' : names.has('yarn.lock') ? 'yarn' : names.has('bun.lockb') || names.has('bun.lock') ? 'bun' : 'npm';
  const runtime = (framework?: string) => `Node.js (${pm})${framework ? ` · ${framework}` : ''}`;
  const serverFramework = ['express', 'fastify', 'hono', 'koa', '@nestjs/core'].find((dep) => dep in deps);
  const frameworkLabel: Record<string, string> = {
    express: 'Express', fastify: 'Fastify', hono: 'Hono', koa: 'Koa', '@nestjs/core': 'NestJS',
  };

  if (has(deps, '@modelcontextprotocol/sdk', 'fastmcp', 'mcp-framework')) {
    return { detectedType: 'mcp-server', detectedRuntime: runtime('MCP SDK'), suggestedPort: 3000, suggestedKind: 'mcp' };
  }
  if (has(deps, ...AI_NODE_DEPS) && !has(deps, 'next', 'nuxt', '@remix-run/react', '@sveltejs/kit', 'astro')) {
    const framework = serverFramework ? frameworkLabel[serverFramework] : 'AI SDK';
    return { detectedType: 'ai-agent', detectedRuntime: runtime(framework), suggestedPort: 3000, suggestedKind: 'agent' };
  }
  if (has(deps, 'next')) return { detectedType: 'web-app', detectedRuntime: runtime('Next.js'), suggestedPort: 3000, suggestedKind: 'app' };
  if (has(deps, 'nuxt')) return { detectedType: 'web-app', detectedRuntime: runtime('Nuxt'), suggestedPort: 3000, suggestedKind: 'app' };
  if (has(deps, '@remix-run/react', '@react-router/dev')) {
    return { detectedType: 'web-app', detectedRuntime: runtime('Remix / React Router'), suggestedPort: 3000, suggestedKind: 'app' };
  }
  if (has(deps, '@sveltejs/kit')) return { detectedType: 'web-app', detectedRuntime: runtime('SvelteKit'), suggestedPort: 3000, suggestedKind: 'app' };
  if (has(deps, 'astro')) return { detectedType: 'web-app', detectedRuntime: runtime('Astro'), suggestedPort: 4321, suggestedKind: 'app' };
  if (serverFramework) {
    return { detectedType: 'api-service', detectedRuntime: runtime(frameworkLabel[serverFramework]), suggestedPort: 3000, suggestedKind: 'app' };
  }
  if (has(deps, 'vite')) {
    return { detectedType: 'web-app', detectedRuntime: runtime('Vite'), suggestedPort: 5173, suggestedKind: 'app' };
  }
  return { detectedType: 'web-app', detectedRuntime: runtime(), suggestedPort: 3000, suggestedKind: 'app' };
}

function detectPython(manifest: string): Detection {
  const text = manifest.toLowerCase();
  const dep = (...names: string[]) => names.some((name) => new RegExp(`(^|[\\s"'\\[,])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9_-])`, 'm').test(text));
  const framework = dep('fastapi') ? 'FastAPI' : dep('flask') ? 'Flask' : dep('django') ? 'Django' : dep('streamlit') ? 'Streamlit' : undefined;
  const runtime = `Python 3.12${framework ? ` · ${framework}` : ''}`;
  if (dep('mcp', 'fastmcp')) return { detectedType: 'mcp-server', detectedRuntime: `Python 3.12 · MCP SDK`, suggestedPort: 8000, suggestedKind: 'mcp' };
  if (dep(...AI_PY_DEPS)) return { detectedType: 'ai-agent', detectedRuntime: runtime, suggestedPort: 8000, suggestedKind: 'agent' };
  if (framework === 'Django' || framework === 'Streamlit') {
    return { detectedType: 'web-app', detectedRuntime: runtime, suggestedPort: framework === 'Streamlit' ? 8501 : 8000, suggestedKind: 'app' };
  }
  return { detectedType: 'api-service', detectedRuntime: runtime, suggestedPort: 8000, suggestedKind: 'app' };
}

function parseEnvKeys(text: string | null): string[] {
  if (!text) return [];
  const keys = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (match && match[1] !== '__proto__') keys.add(match[1]);
    if (keys.size >= 100) break;
  }
  return [...keys];
}

function exposedPort(dockerfile: string | null): number | null {
  const match = dockerfile ? /^\s*EXPOSE\s+(\d{1,5})/im.exec(dockerfile) : null;
  const value = match ? Number(match[1]) : NaN;
  return value >= 1 && value <= 65535 ? value : null;
}

function offlineResult(parsed: ParsedRepoUrl, requestedBranch: string | undefined, note: string): GitHubInspectResult {
  const branch = requestedBranch || 'main';
  return {
    repoUrl: parsed.repoUrl,
    owner: parsed.owner,
    repo: parsed.repo,
    defaultBranch: branch,
    branches: [branch],
    description: null,
    isPrivate: false,
    reachable: false,
    detectedType: 'web-app',
    detectedRuntime: 'Unknown',
    hasDockerfile: false,
    suggestedPort: 3000,
    suggestedName: suggestName(parsed.repo),
    suggestedKind: 'app',
    suggestedEnvKeys: [],
    note,
  };
}

export async function inspectGitHubRepo(rawUrl: string, requestedBranch?: string): Promise<GitHubInspectResult> {
  const parsed = parseRepoUrl(rawUrl);
  if (!parsed) {
    throw new InspectInputError('Expected a GitHub URL (https://github.com/owner/repo), owner/repo, or an HTTP(S)/SSH Git URL');
  }
  if (!parsed.isGitHub) {
    return offlineResult(parsed, requestedBranch,
      `Only GitHub repositories can be inspected. ${parsed.host} will be cloned as-is at deploy time; make sure the branch exists.`);
  }

  const { owner, repo } = parsed;
  let meta: { default_branch?: string; description?: string | null; private?: boolean };
  try {
    meta = await githubJson(`/repos/${owner}/${repo}`);
  } catch (error) {
    const note = error instanceof GitHubApiError
      ? error.message === 'rate-limited'
        ? 'GitHub API rate limit reached. Set GITHUB_TOKEN on the TailRail server for higher limits; deployment will still try to clone the repository.'
        : error.status === 404
          ? `Repository ${owner}/${repo} was not found or is private. Set GITHUB_TOKEN on the TailRail server to inspect private repositories; cloning needs git credentials on the host.`
          : `GitHub API returned ${error.message}; repository details are unavailable.`
      : 'Could not reach the GitHub API (network error or timeout); repository details are unavailable.';
    return offlineResult(parsed, requestedBranch, note);
  }

  const defaultBranch = meta.default_branch || 'main';
  const notes: string[] = [];
  const listContents = (ref: string) =>
    githubJson<RepoFile[] | RepoFile>(`/repos/${owner}/${repo}/contents?ref=${encodeURIComponent(ref)}`);

  let branch = requestedBranch || defaultBranch;
  const [branchList, firstContents] = await Promise.all([
    githubJson<Array<{ name: string }>>(`/repos/${owner}/${repo}/branches?per_page=10`).catch(() => null),
    listContents(branch).catch((error: unknown) => error),
  ]);
  let contents: RepoFile[] | RepoFile | null = firstContents instanceof Error ? null : (firstContents as RepoFile[] | RepoFile);
  let branchMissing = false;
  if (firstContents instanceof Error) {
    if (firstContents instanceof GitHubApiError && firstContents.status === 404 && requestedBranch && requestedBranch !== defaultBranch) {
      branchMissing = true;
      notes.push(`Branch "${requestedBranch}" was not found; inspected the default branch "${defaultBranch}" instead.`);
      branch = defaultBranch;
      contents = await listContents(branch).catch(() => null);
    } else if (firstContents instanceof GitHubApiError && firstContents.status === 404) {
      notes.push('The repository appears to be empty.');
    }
    if (!contents && !notes.length) notes.push('Could not list repository files; detection is approximate.');
  }

  const branches = [...new Set([
    defaultBranch,
    ...(requestedBranch && !branchMissing ? [requestedBranch] : []),
    ...(branchList ?? []).map((entry) => entry.name),
  ])];
  const files = Array.isArray(contents) ? contents : [];
  const names = new Set(files.filter((file) => file.type === 'file').map((file) => file.name));
  const small = (name: string) => {
    const file = files.find((entry) => entry.name === name && entry.type === 'file');
    return !!file && file.size <= 128 * 1024;
  };
  const envFile = ['.env.example', '.env.sample', '.env.template', 'example.env'].find(small);
  const pyManifest = small('requirements.txt') ? 'requirements.txt' : small('pyproject.toml') ? 'pyproject.toml' : null;

  const hasDockerfile = names.has('Dockerfile');
  const [pkgText, envText, pyText, dockerfileText] = await Promise.all([
    small('package.json') ? githubRaw(owner, repo, 'package.json', branch) : null,
    envFile ? githubRaw(owner, repo, envFile, branch) : null,
    pyManifest && !names.has('package.json') ? githubRaw(owner, repo, pyManifest, branch) : null,
    hasDockerfile && small('Dockerfile') ? githubRaw(owner, repo, 'Dockerfile', branch) : null,
  ]);

  let detection: Detection;
  if (names.has('package.json')) {
    detection = detectNode(pkgText, names);
  } else if (names.has('requirements.txt') || names.has('pyproject.toml')) {
    detection = detectPython(pyText ?? '');
  } else if (names.has('go.mod')) {
    detection = { detectedType: 'api-service', detectedRuntime: 'Go 1.23', suggestedPort: 8080, suggestedKind: 'app' };
  } else if (names.has('index.html')) {
    detection = { detectedType: 'static-site', detectedRuntime: 'Static HTML · nginx', suggestedPort: 8080, suggestedKind: 'app' };
  } else if (hasDockerfile) {
    detection = { detectedType: 'custom-docker', detectedRuntime: 'Dockerfile', suggestedPort: 3000, suggestedKind: 'app' };
  } else {
    detection = { detectedType: 'custom-docker', detectedRuntime: 'Unknown', suggestedPort: 3000, suggestedKind: 'app' };
    if (files.length) notes.push('No recognized manifest at the repository root; add a Dockerfile for a reliable build.');
  }
  if (hasDockerfile) {
    const exposed = exposedPort(dockerfileText);
    if (exposed) detection.suggestedPort = exposed;
    detection.detectedRuntime = detection.detectedRuntime === 'Dockerfile' || detection.detectedRuntime === 'Unknown'
      ? 'Dockerfile' : `${detection.detectedRuntime} · Dockerfile`;
  }
  detection.suggestedKind = kindFor(detection.detectedType);

  return {
    repoUrl: parsed.repoUrl,
    owner,
    repo,
    defaultBranch,
    branches,
    description: meta.description ?? null,
    isPrivate: !!meta.private,
    reachable: true,
    ...detection,
    hasDockerfile,
    suggestedName: suggestName(repo),
    suggestedEnvKeys: parseEnvKeys(envText),
    ...(notes.length ? { note: notes.join(' ') } : {}),
  };
}
