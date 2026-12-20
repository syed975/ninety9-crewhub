// Vite build for CrewHub (F69). Three small additions to the defaults:
//   1. A build id (the commit on Netlify) baked into the app as __BUILD_ID__ and written to
//      dist/version.json. The open app compares the two to offer "Update ready" (src/lib/update.ts).
//   2. dist/sw.js gets the same id in its cache name, so every release clears the old caches.
//   3. index.html preloads the Supabase client chunk (src/lib/sbclient.ts) next to the app, so
//      splitting it out doesn't add a round trip.
import { defineConfig, type Plugin } from 'vite';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const BUILD_ID = (process.env.COMMIT_REF || '').slice(0, 12) || Date.now().toString(36);

function release(): Plugin {
  let outDir = 'dist';
  return {
    name: 'crewhub-release',
    apply: 'build',
    configResolved(c) { outDir = resolve(c.root, c.build.outDir); },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build: BUILD_ID }) + '\n' });
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        const chunk = Object.values(ctx.bundle ?? {}).find((c) => c.type === 'chunk' && !!c.facadeModuleId?.endsWith('src/lib/sbclient.ts'));
        if (!chunk || chunk.type !== 'chunk') return [];
        // The chunk itself plus any shared chunk it needs that isn't the entry.
        const files = [chunk.fileName, ...chunk.imports.filter((f) => !(ctx.bundle?.[f] as { isEntry?: boolean } | undefined)?.isEntry)];
        return files.map((f) => ({ tag: 'link', attrs: { rel: 'modulepreload', crossorigin: '', href: '/' + f }, injectTo: 'head' as const }));
      },
    },
    closeBundle() {
      const sw = resolve(outDir, 'sw.js');
      if (existsSync(sw)) writeFileSync(sw, readFileSync(sw, 'utf8').replace(/__BUILD__/g, BUILD_ID));
    },
  };
}

export default defineConfig({
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID) },
  plugins: [release()],
});
