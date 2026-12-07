## Summary
- Briefly describe the change and which packages are affected (`@subflow/worker`, `@subflow/web-miniapp`, `@subflow/web-admin`, or docs).

## Checklist
- [ ] Built cleanly (`npm run typecheck && npm run build`)
- [ ] Passed Mini App Zero-Leak & Brotli budget scan (`npm run scan`)
- [ ] Passed all `workerd` runtime tests (`npm test`)
- [ ] Verified Pages Functions bundles build cleanly
- [ ] No `.dev.vars`, `.wrangler/`, machine paths, or credentials included
- [ ] Updated `CHANGELOG.md` / bilingual docs if user-facing behavior changed
