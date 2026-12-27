import type { FastifyInstance } from 'fastify';
import type { McpServers } from '../../packages/integrations/mcp-servers.ts';

/** The user's MCP servers. A command line never enters Store.command or plug-in RPC. */
export function registerMcpServerRoutes(app: FastifyInstance, servers: McpServers): void {
  const options = { bodyLimit: 256 * 1024 };
  app.get('/api/mcp-servers', async (_request, reply) => { reply.header('Cache-Control', 'no-store'); return servers.view(); });
  app.put('/api/mcp-servers', options, async (request, reply) => { reply.header('Cache-Control', 'no-store'); return servers.save(request.body); });
  app.delete('/api/mcp-servers', options, async (request, reply) => { reply.header('Cache-Control', 'no-store'); return servers.remove(request.body); });
  app.post('/api/mcp-servers/check', options, async (request, reply) => { reply.header('Cache-Control', 'no-store'); return servers.check(request.body); });
}
