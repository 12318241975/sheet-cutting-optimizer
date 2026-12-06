# Sheet Cutting Optimizer

A browser tool that plans how to cut rectangular MDF pieces from stock sheets with straight
(guillotine) cuts, lets you adjust the result by hand, and exports dimensioned cutting sheets
as PDF or PNG. It is a static site with no server: everything runs in the browser, and it can
be installed as an offline app (PWA).

The spec is in [BRIEF.md](BRIEF.md). Choices made where the brief is silent are in
[DECISIONS.md](DECISIONS.md).

## Run

Requires Node 22 or newer.

```sh
npm install
npm run dev        # http://localhost:5173/sheet-cutting-optimizer/
```

## Test

```sh
npm test           # Vitest, single run
npm run test:watch # Vitest, watch mode
npm run lint       # ESLint
npm run format     # Prettier (format:check in CI)
npm run build      # type-check + production build into dist/
npm run bench      # packer benchmark table → bench/results/packers.md
```

## Deploy

Every push runs lint, format check, tests and build in GitHub Actions
(`.github/workflows/ci.yml`). A push to `main` also deploys `dist/` to GitHub Pages.
Vite's `base` is set to the repo name (`/sheet-cutting-optimizer/`) in `vite.config.ts`;
change it there if the repo is renamed.

## Layout

| Path           | Contents                                               |
| -------------- | ------------------------------------------------------ |
| `src/types.ts` | Core data model and the `Packer` interface             |
| `src/parser`   | Text input parsing                                     |
| `src/solver`   | Packing algorithms, scoring, portfolio (no UI imports) |
| `src/cutTree`  | Cut tree, cut list, guillotine checker                 |
| `src/ui`       | React components: inputs, editor                       |
| `src/export`   | PDF / PNG export                                       |
| `tests/`       | Shared fixtures and validator                          |
| `bench/`       | Benchmark runner                                       |

All lengths are stored as integers in 0.1 mm and shown in mm.
