# TailRail

Self-hosted Railway-style Tailnet PaaS with a selectable **Nitro** or **Nginx** gateway, Tailscale sidecar support, and an **MCP server** (Streamable HTTP + stdio) for agents deploying apps and child agents.

## Quick Start

```bash
pnpm install
pnpm run dev      # API + MCP on :4242, Vite UI on :5173
# or
pnpm run build && pnpm run start   # Single server on :4242
```

## MCP Configuration

- **Streamable HTTP:** `http://<tailscale-ip>:4242/mcp` (or `http://127.0.0.1:4242/mcp`)
- **Stdio:**
  ```json
  {
    "mcpServers": {
      "tailrail": {
        "command": "npx",
        "args": ["tsx", "/home/manik/Documents/tailrail/server/mcp-stdio.ts"]
      }
    }
  }
  ```
