import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

import babel from '@rolldown/plugin-babel';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { lingui, linguiTransformerBabelPreset } from '@lingui/vite-plugin';
import { defineConfig, loadEnv } from 'vite';

import { serveLocalSkiMap } from './tools/ski/serveLocalSkiMap';

interface PackageMetadata {
  readonly version: string;
}

const packageMetadata = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
) as PackageMetadata;
const crossOriginIsolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
} as const;

function readCommitHash(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

function normalizeBasePath(value: string | undefined): string {
  if (value === undefined || value.trim() === '' || value === '/') {
    return '/';
  }

  return `/${value.replace(/^\/+|\/+$/g, '')}/`;
}

export default defineConfig(({ command, isPreview, mode }) => {
  const environment = loadEnv(mode, process.cwd(), '');
  const base = normalizeBasePath(environment.BASE_PATH);

  return {
    base,
    // Lingui macros expand in the first Babel pass so React Compiler analyzes the
    // expanded components in the second pass.
    plugins: [
      react(),
      lingui(),
      babel({ presets: [linguiTransformerBabelPreset()] }),
      babel({ presets: [reactCompilerPreset()] }),
      command === 'serve' && !isPreview
        ? {
            name: 'local-ski-map',
            configureServer(server) {
              server.middlewares.use(
                `${server.config.base}__ski-map`,
                serveLocalSkiMap(
                  join(homedir(), '.cache/trail-planner/ski/world-ski.pmtiles'),
                ),
              );
            },
          }
        : undefined,
    ],
    server: { headers: crossOriginIsolationHeaders },
    preview: { headers: crossOriginIsolationHeaders },
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    define: {
      __APP_VERSION__: JSON.stringify(packageMetadata.version),
      __BUILD_COMMIT__: JSON.stringify(readCommitHash()),
      __BUILD_TIMESTAMP__: JSON.stringify(new Date().toISOString()),
      __BUILD_MODE__: JSON.stringify(mode),
    },
    build: {
      sourcemap: false,
      // Deployed with the app: names every bundled package and version with its license
      // text, as MPL-2.0 (mediabunny) requires for code shipped in executable form.
      license: { fileName: 'third-party-licenses.md' },
    },
  };
});
