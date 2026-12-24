import { orchestrationBridge } from '@/core/desktop/orchestrationBridge';
import { registerAssistantTool } from './toolRegistry';

export function assistantMcpToolName(serverName: string, toolName: string): string {
  const slug = `${serverName}_${toolName}`.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 57);
  return `mcp_${slug}`;
}

export async function registerWorkspaceMcpTools(workspacePath: string | null): Promise<() => void> {
  const servers = await orchestrationBridge().listMcpServers(workspacePath, true);
  const cleanups: Array<() => void> = [];
  for (const server of servers) {
    for (const tool of server.tools) {
      cleanups.push(registerAssistantTool({
        declaration: {
          name: assistantMcpToolName(server.name, tool.name),
          description: `${tool.description || 'Configured MCP tool'} Requires owner approval before execution.`,
          parameters: { type: 'object', additionalProperties: true },
        },
        execute: (input) => ({
          kind: 'change',
          change: {
            kind: 'mcpTool',
            workspacePath,
            serverName: server.name,
            toolName: tool.name,
            arguments: input,
          },
        }),
      }));
    }
  }
  return () => { for (const cleanup of cleanups) cleanup(); };
}
