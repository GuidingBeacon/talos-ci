import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { build } from 'tsup';
import { formatApplicationVersion } from '../src/shared/version.mjs';

const buildId = randomUUID();
const version = formatApplicationVersion();
const env = { ...process.env, TALOS_BUILD_ID: buildId, TALOS_BUILD_VERSION: version };
for (const [binary, args] of [
  ['node_modules/typescript/bin/tsc', ['--noEmit']],
  ['node_modules/vite/bin/vite.js', ['build']],
]) {
  const result = spawnSync(process.execPath, [binary, ...args], { stdio: 'inherit', env });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
await build({
  entry: ['src/server/index.ts'], format: ['esm'], outDir: 'dist-server',
  external: ['better-sqlite3'],
  define: { __TALOS_BUILD_ID__: JSON.stringify(buildId), __TALOS_BUILD_VERSION__: JSON.stringify(version) },
});
console.log(`Talos version ${version} PST`);
