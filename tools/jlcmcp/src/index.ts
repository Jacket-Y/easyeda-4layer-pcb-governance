import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { pathToFileURL } from 'node:url';
import { BridgeClient } from './bridge-client.js';
import { registerStateTools } from './tools/state.js';
import { registerComponentTools } from './tools/components.js';
import { registerRoutingTools } from './tools/routing.js';
import { registerCopperKeepoutTools } from './tools/copper-keepout.js';
import { registerSilkscreenTools } from './tools/silkscreen.js';
import { registerAdvancedTools } from './tools/advanced.js';
import { registerSchematicTools } from './tools/schematic.js';
import { registerAgentTools } from './tools/agent.js';
import { registerCalculatorTools } from './tools/calculators.js';
import { registerGatewayTools } from './tools/gateway.js';
import { registerProTools } from './tools/pro.js';
import { registerGovernanceTools } from './tools/governance.js';

export function isReadOnlyMode(): boolean {
  return (
    process.env.JLCEDA_READONLY === '1' ||
    process.env.JLCEDA_READONLY === 'true' ||
    process.argv.includes('--readonly')
  );
}

export function registerAllTools(server: any, bridge: BridgeClient, opts?: { readOnly?: boolean }): void {
  const readOnly = Boolean(opts?.readOnly);
  registerStateTools(server, bridge);
  if (!readOnly) {
    registerComponentTools(server, bridge);
    registerRoutingTools(server, bridge);
    registerCopperKeepoutTools(server, bridge);
  }
  registerSilkscreenTools(server, bridge, { readOnly });
  registerAdvancedTools(server, bridge, { readOnly });
  registerSchematicTools(server, bridge);
  if (!readOnly) {
    registerAgentTools(server, bridge);
  }
  registerCalculatorTools(server);
  registerGatewayTools(server, bridge, { readOnly });
  registerProTools(server, bridge, { readOnly });
  registerGovernanceTools(server, bridge, { readOnly });
}

async function main() {
  const readOnly = isReadOnlyMode();
  const bridge = new BridgeClient();

  const server = new McpServer({
    name: readOnly ? 'jlceda-readonly' : 'jlceda',
    version: '1.1.0',
  });

  registerAllTools(server, bridge, { readOnly });

  // 首次调用工具时惰性连接官方 Bridge Server（自动发现/拉起）
  process.stderr.write(
    `[jlceda] 官方栈: Run API Gateway + easyeda-api-skill (端口 49620-49629)${readOnly ? ' [READ-ONLY 机械只读模式]' : ''}\n`,
  );
  // Start MCP stdio transport
  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Graceful shutdown
  process.on('SIGINT', async () => {
    await bridge.disconnect();
    process.exit(0);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('MCP server failed to start:', err);
    process.exit(1);
  });
}
