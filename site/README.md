# gpu.titan-lang.dev

Source for [gpu.titan-lang.dev](https://gpu.titan-lang.dev): the `titan-gpu` manual (built from `../doc/`), the agent skill (`../skills/titan-gpu/SKILL.md`), the changelog (`../CHANGELOG.md`), and a landing page with unified native/browser examples. It uses the [`@titan-lang/cassini`](https://github.com/mascarenhas/titan-lang-dev/tree/main/packages/cassini) theme and components from titan-lang.dev, and deploys to the assets-only Cloudflare Worker `titan-gpu`.

## Prerequisites

Node.js `>=22.23.4` with `npm`. `scripts/shots.mjs` also needs a Chromium or `chrome-headless-shell` executable in `TITAN_CHROME`.

## Build

Run from this directory:

```sh
node scripts/fetch-sources.mjs   # must run before the first `npm ci`
npm ci
npm run build                    # Astro site + Pagefind index, into dist/
npm run verify                   # brand contrast, links/fragments/assets, screenshots, Cloudflare limits
node scripts/shots.mjs           # every route in Chromium: no console errors, Pagefind answers, PNGs
npm run dev                      # local preview with live reload
```

`fetch-sources.mjs` uses only Node built-ins. It downloads the commit tarballs pinned in `sources.json` (Cassini, the Titan TextMate grammar, and the Titan crest) into the gitignored `.generated/cache/`. It copies Cassini's web fonts into `public/fonts/`, and stages `../doc/`, the skill and `../CHANGELOG.md` into `.generated/docs/`.

## Deployment

`.github/workflows/site.yml` builds and verifies the site with no credentials, and uploads it as the `site-dist` artifact. Deploying is opt-in via the repository variable `GPU_SITE_DEPLOY=true` using secret `CF_API_TOKEN` and variable `CF_ACCOUNT_ID`, deploying to Cloudflare Worker `titan-gpu` (`https://gpu.titan-lang.dev`).
