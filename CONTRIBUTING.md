# Contributing to SubFlow Cloudflare Edition

> **Language / زبان:** **English** | [**🇮🇷 راهنمای فارسی (docs/fa/CONTRIBUTING.fa.md)**](./docs/fa/CONTRIBUTING.fa.md)

Contributions, bug reports, adapter improvements, and Cloudflare edge optimizations are welcome!

## Local Development

```bash
git clone https://github.com/gm0682020-hue/subflow-cloudflare.git
cd subflow-cloudflare
npm ci
cp packages/worker/.dev.vars.example packages/worker/.dev.vars
npm run typecheck
npm run build
npm test
```

## Quality Gates

Before opening a Pull Request or tagging a release:
1. Work on a feature/fix branch (`feat/...`, `fix/...`, `docs/...`), never directly on `main`.
2. Use Conventional Commits (`feat(scope): summary`, `fix(scope): summary`, `docs(scope): summary`).
3. Ensure every automated check passes locally:
   - `npm run typecheck`
   - `npm run build`
   - `npm run scan`
   - `npm test`
   - `(cd packages/web-miniapp && npx wrangler pages functions build --build-output-directory=dist --outfile=/tmp/mini.js)` (and same for `packages/web-admin`)
4. Keep Worker runtime imports free of `better-sqlite3`, `undici`, `node:fs`, or `node:child_process`.
5. Keep Mini App client bundles (`packages/web-miniapp`) strictly zero-leak (zero hardcoded Persian characters, brand literals, inline `style=` attributes, or external CDNs).
6. Never commit `.dev.vars`, `.env`, `.wrangler/`, local paths, or real tokens.

## Security

Please report security vulnerabilities privately as outlined in [`SECURITY.md`](./SECURITY.md) rather than opening public GitHub issues.
