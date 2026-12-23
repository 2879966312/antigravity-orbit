import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createOrbitServer } from './server.js';

function getArg(flag: string): string | undefined {
  const prefix = `${flag}=`;
  const found = process.argv.slice(2).find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

async function main(): Promise<void> {
  const { server } = createOrbitServer({
    dataDir: getArg('--data-dir'),
    geminiDir: getArg('--gemini-dir'),
    appHtmlPath: getArg('--app-html'),
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('antigravity-orbit MCP server failed:', err);
  process.exit(1);
});
