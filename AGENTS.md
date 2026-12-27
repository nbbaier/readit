# readit

Distraction-free article reader. A Hono worker (`worker/index.ts`) fetches a
page, parses it with linkedom, and extracts the article with
`@mozilla/readability`. A React + Vite frontend (`src/`) calls the worker's
API. Both ship as one Cloudflare Worker with static assets.

## Commands
- Dev: `bun run dev` (Vite with `@cloudflare/vite-plugin`, runs the worker too).
- Build: `bun run build` (`tsc -b`, then `vite build`).
- Lint and format: `bun run lint` (`biome check .`); fix with
  `bunx biome check --write .`.
- Test: `bun test` (`test/`, with `fetch` mocked).

## Two build contexts
- Frontend `src/` is typechecked by `tsconfig.app.json` (DOM types).
- Worker `worker/` is typechecked by `tsconfig.worker.json`
  (`@cloudflare/workers-types`). The worker has no browser DOM; linkedom's
  `parseHTML` supplies the document Readability needs.
- The client build lands in `dist/client`, which `wrangler.jsonc` serves
  through the `ASSETS` binding.

## Request routing in `worker/index.ts`
Order matters; a new route must slot in before the catch-all.
1. `GET /api/read?url=...` returns the Readability article as JSON.
2. `GET /*` renders the article as HTML when the path looks like a URL
   (`http...` or `name.tld...`), is not under `api/`, and has no static-file
   extension.
3. Everything else falls through to `c.env.ASSETS.fetch`, including unknown
   `/api/*` paths.

## Gotchas
- Readability is not a sanitizer. The worker's HTML page escapes text with
  `hono/html` and blocks scripts with a CSP; the React view runs DOMPurify.
- `worker/env.ts` derives `Env` from the `Website` export in `alchemy.run.ts`
  (Alchemy v2). Keep that import `import type`: a value import would pull
  Alchemy into the worker bundle.
- Two deploy paths target the same `readit` Worker: `bun run deploy` uses
  `wrangler deploy` with `wrangler.jsonc`, while `alchemy deploy` uses
  `alchemy.run.ts`. Keep their settings in step. Deploy only when asked.

## Code style
Biome: tabs, double quotes. Strict TypeScript. Narrow caught errors with
`e instanceof Error`. Worker responses go through `c.json()` / `c.html()`.

## Done means
`bun run build`, `bun run lint` and `bun test` pass.
