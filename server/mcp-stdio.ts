#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { seedDefaultProjectIfEmpty } from './db.js';
import { createTailRailMcpServer } from './mcp.js';
import { getTailscaleStatus } from './tailscale.js';

async function main() {
  const ts = await getTailscaleStatus();
  seedDefaultProjectIfEmpty(ts.tailnetDomain, ts.selfTailscaleIp);

  const server = createTailRailMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[TailRail MCP stdio] Ready for agent connections');
}

main().catch((err) => {
  console.error('[TailRail MCP stdio] Fatal:', err);
  process.exitCode = 1;
});
