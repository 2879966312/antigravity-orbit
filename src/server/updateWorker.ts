import { applyStagedPluginUpdate, writeUpdateState } from './updater.js';

function getArg(flag: string): string | undefined {
  const prefix = `${flag}=`;
  const found = process.argv.slice(2).find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

async function main(): Promise<void> {
  const stagedDir = getArg('--staged');
  const pluginDir = getArg('--plugin');
  const backupDir = getArg('--backup');
  const dataDir = getArg('--data-dir');
  const targetVersion = getArg('--version') || 'latest';

  if (!stagedDir || !pluginDir || !backupDir || !dataDir) {
    throw new Error('Missing required update worker arguments.');
  }

  // Brief settle delay so parent MCP response returns cleanly before replacing plugin files
  await new Promise((r) => setTimeout(r, 350));

  try {
    applyStagedPluginUpdate({ stagedDir, pluginDir, backupDir });
    writeUpdateState(dataDir, {
      status: 'completed',
      targetVersion,
      message: `Updated to v${targetVersion}. Restart Antigravity to load the new version.`,
      needsRestart: true,
      updatedAt: Date.now(),
    });
  } catch (err) {
    writeUpdateState(dataDir, {
      status: 'failed',
      targetVersion,
      error: (err as Error).message || 'Failed to install update',
      updatedAt: Date.now(),
    });
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('antigravity-orbit update-worker failed:', err);
  process.exit(1);
});
