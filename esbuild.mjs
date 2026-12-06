import * as esbuild from 'esbuild';

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

/** Bundle da extensão (vai no .vsix). */
const extension = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node18',
  outfile: 'dist/extension.js',
  external: ['vscode'],
  minify: production,
  sourcemap: !production,
  sourcesContent: false,
  logLevel: 'info',
};

/** Módulos sem dependência do vscode, compilados isolados para os testes (não vão no .vsix). */
const testLibs = {
  entryPoints: ['src/directline.ts', 'src/markdown.ts', 'src/agents.ts', 'src/configServer.ts', 'src/chatViewProvider.ts', 'src/profile.ts', 'src/profileManager.ts', 'src/providers/config.ts', 'src/providers/session.ts', 'src/providers/openaiCompatible.ts', 'src/providers/ollama.ts', 'src/providers/anthropic.ts', 'src/providers/directlineProvider.ts', 'src/projectContext.ts', 'src/environmentInventory.ts', 'src/providers/fallback.ts', 'src/flowTemplate.ts', 'src/serverManager.ts', 'src/workspaceTools.ts', 'src/applyPlan.ts', 'src/sync/githubClient.ts', 'src/workspaceEdits.ts', 'src/vendor/continue/postprocessing.ts', 'src/vendor/continue/AutocompleteDebouncer.ts'],
  external: ['vscode'],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node18',
  outdir: 'out',
  logLevel: 'warning',
};

if (watch) {
  const ctx = await esbuild.context(extension);
  await ctx.watch();
  console.log('[watch] observando alterações…');
} else {
  await esbuild.build(extension);
  if (!production) await esbuild.build(testLibs);
}
