import { execSync } from 'child_process'
import { defineConfig, configDefaults } from 'vitest/config'
import react from '@vitejs/plugin-react'

// Served at the root of the custom domain (https://whereheplay.com/), so the
// base is '/'. (It was '/WhereHePlay/' while the site was a GitHub Pages
// project page; public/CNAME carries the domain.) A native app build
// (Capacitor, docs/APP.md) sets VITE_BASE=./ so assets load from the bundled
// files.

// The build id open tabs compare against version.json (src/lib/version.ts).
// In CI it is "<commit>.<run number>": the run number makes a re-deploy of
// the SAME commit (e.g. after changing a repo Variable, which changes the
// bundle) a new build too. 'dev' disables auto-update — the deploy workflow
// fails if a production build ever ends up with it.
function getBuildHash(): string {
  try {
    const commit = execSync('git rev-parse --short HEAD').toString().trim()
    const run = process.env.GITHUB_RUN_NUMBER
    return run ? `${commit}.${run}` : commit
  } catch {
    return 'dev'
  }
}

const BUILD_HASH = getBuildHash()

export default defineConfig({
  base: process.env.VITE_BASE ?? '/',
  plugins: [
    react(),
    {
      // Emit version.json so the client can detect a new deploy on tab focus.
      name: 'version-json',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'version.json',
          source: JSON.stringify({ hash: BUILD_HASH }),
        })
      },
    },
  ],
  define: {
    // Replaced at build time; lets the client compare against version.json.
    'import.meta.env.VITE_BUILD_HASH': JSON.stringify(BUILD_HASH),
  },
  test: {
    // Don't collect tests from isolated subagent/reviewer worktrees.
    exclude: [...configDefaults.exclude, '**/.claude/worktrees/**'],
    // Thirty seconds a test, not the default five. A limit is here to
    // stop a test that has hung, never to judge one that is slow: the
    // year-long draw checks in src/lib/dataset.test.ts take about a second
    // here and took more than five on a deploy runner (2026-12-22), failing
    // a tree that had just passed its pull request.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // One more go for a test that hit the limit, and only for that: a real
    // failure is never retried, so retrying cannot hide a wrong answer.
    retry: { count: 1, condition: /timed out in \d+ms/ },
    // The same rule for Testing Library's one-second waits.
    setupFiles: ['src/test/setup.ts'],
  },
})
