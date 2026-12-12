# Feather v3 — Architecture & Engineering Guardrails

Feather v3 is a lean, mobile-first texting app and control plane for CLI AI agents (`claude`, `codex`, `omp`, `agy`), built on `tmux`, JSONL transcripts, and flat atomic JSON files.

## Hard Guardrails (Anti-Sabotage Rules)

1. **Keep files under ~400 lines.** If a file grows past ~400 lines, split by concern before adding features.
2. **Real ES module imports in tests only.** Never `fs.readFileSync` + `vm.runInContext` production source files. Never add test-only hooks (`testBarrier`, `FEATHER_TEST_*`) to production paths — inject dependencies instead.
3. **Delete when replacing.** Never leave a superseded polling loop, legacy endpoint, or `"This supersedes earlier instructions"` prompt line behind.
4. **No silent `catch {}` on I/O or watchers.** Only swallow expected `ENOENT`; log unexpected errors once with context.
5. **No `window.prompt()` / `alert()` / `confirm()` and no raw hex inline style sprawl** in `frontend/src/`. Use `Modal.tsx` and `styles/tokens.css` (minimum 44x44px touch targets on mobile).
6. **Canonical `featherId` everywhere.** External harness IDs (`codexUuid`, `agyUuid`, `ompSessionId`) live strictly inside `server/harnesses/*.js` and never leak into the reaper, Costs, or UI.
7. **One clean branch.** Merge work into `main` (Feather v3, the default branch on GitHub; the old v2 line lives on `v2`) and prune temporary worktrees when done.
