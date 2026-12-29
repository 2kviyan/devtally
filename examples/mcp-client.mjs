// Calls the DevTally MCP server the way an AI agent does.
//
//   node examples/mcp-client.mjs                        list the tools
//   node examples/mcp-client.mjs get_coding_stats       call a tool
//   node examples/mcp-client.mjs get_session_history '{"limit": 5}'
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const [tool, args = '{}'] = process.argv.slice(2);
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

const client = new Client({ name: 'devtally-example', version: '1.0.0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp'], env: process.env }));
try {
  if (!tool) {
    const { tools } = await client.listTools();
    for (const t of tools) console.log(`${t.name}\n  ${t.description}`);
  } else {
    const result = await client.callTool({ name: tool, arguments: JSON.parse(args) });
    if (result.isError) {
      console.error(result.content[0].text);
      process.exitCode = 1;
    } else {
      console.log(JSON.stringify(result.structuredContent, null, 2));
    }
  }
} finally {
  await client.close();
}
