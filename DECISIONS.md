# Decisions

Choices made where the brief is silent or left a question open. Newest at the bottom of each milestone.

## Milestone 0

- **Brief file.** The brief arrived as `Sheet Cutting Optimizer.md`; renamed to `BRIEF.md` as the brief instructs.
- **Repo is public** (user's choice, 2026-12-05). GitHub Pages on a private repo needs a paid plan.
- **Repo name** `sheet-cutting-optimizer`; Vite `base` is `/sheet-cutting-optimizer/`.
- **TypeScript 6.0, not 7.** The Vite template ships TS 7, but typescript-eslint supports only `<6.1`. Pinned `~6.0.3`.
- **ESLint instead of oxlint.** The template now ships oxlint; the brief asks for ESLint, so it was swapped.
- **Known audit warnings.** `vite-plugin-pwa@2` → `workbox-build` → `glob`/`minimatch` has moderate advisories. Build-time only (never shipped to the browser); the only "fix" downgrades the PWA plugin a major version. Accepted.
- **Orientation convention.** Input `A x B` means `w = A` (x extent) and `h = B` (y extent). x right, y down. A cut at `at` removes the kerf band `[at, at + kerf)`.
- **Cut tree is binary.** Each split node cuts once and has exactly two children (before / after the kerf). A strip of many pieces is a chain of splits. Leaves without a placement are leftover material.
- **Packer signature.** `pack(pieces, stock, settings)` as in the brief. Per-run choices (sort method, rotation, block grouping) travel in a `Settings` copy; a packer given `sort: 'all'` uses `'area'`.
- **Piece rotation override.** `Piece.canRotate` is optional; undefined follows the global setting.
- **Unplaced pieces** are `PieceInstance`s (uid `p1#0`, piece id) on the layout.
- **Lint boundary.** ESLint forbids `src/solver`, `src/cutTree`, `src/parser` from importing React, `.tsx` files or `src/ui`.
- **CI** runs lint, Prettier check, tests and build on every push; the deploy job runs only on `main`. Node 22 in CI.
- **PWA icons** are generated PNGs (192/512) of a cut sheet; no image dependency added.
