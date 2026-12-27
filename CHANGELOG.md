# Changelog

All notable changes to BioTrace are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 1.5.0

### Added

- Opt-in image forensics under `integrity.forensics`: metadata and
  generator fingerprints, JPEG quantisation, palette, geometry,
  noise, resampling, copy-move and spectral detectors, plus an
  advisory AI-generation ensemble. Signals enter the evidence
  pipeline as `image_forensics` and `ai_generation` families with
  caps of 55 and 40. Error-level analysis is reported as skipped;
  this build has no JPEG re-encoder.
- Batch mode: `batch-manifest` analyses many items in one run,
  `batch-shard-index` and `batch-shard-count` slice a manifest for
  matrix jobs, and `batch-merge` combines per-item reports into a
  summary with cross-paper duplicate figure detection and usage
  accounting. Labels and comments stay off in batch mode.
- Optional cross-paper image-region matching uses local OpenCV and
  reports matched regions and differences in supplied descriptions
  or article captions for review.

## [1.4.0] - 2026-12-22

### Added

- Seed replay reports `coverage_fraction`, `series_searched` and
  `series_available`. Series are searched by priority: whole columns
  and figure series first, then group subsequences, half segments and
  parity subsequences, with a cap of 16 series stated in
  `searched_space`.
- Reports carry an `attestation` object with the config hash, commit
  SHA, report content hash and lineage output hashes for comparison.

## [1.3.0] - 2026-12-22

- Improved authenticity replay reporting, coverage metadata and figure uncertainty documentation.

### Added

- Affine standardised-sequence seed replay for normal, uniform,
  exponential and lognormal values, with group and parity subsequence
  search, fitted parameter reporting, coverage reporting and
  resolution heterogeneity evidence.
- Dataset summaries now give `file_columns` and `selected_columns`.
- The figure-only example shows `report.include_extracted_points`.

### Fixed

- Evidence `statistic` may be null in the report schema, matching
  `p_value`, `q_value` and `effect_size`. Metadata evidence has no
  statistic.
- Footnote markers are stripped only from numeric cells, so sample
  IDs keep their suffixes.
- A seed replay search that stops before the defined coverage
  completes now carries incomplete-coverage evidence and does not
  give a clean `no_concern_detected` verdict.

- Extended the authenticity example-test timeout to allow seed replay to
  finish on slower CI runners.

### Security

- Updated npm dependencies to patched versions for the current
  Dependabot advisories.

## [1.2.0] - 2026-12-22

### Added

- Opt-in data authenticity check under the `integrity` config section.
  It examines datasets, figures, reported summary statistics and
  analysis code, compares the evidence with the declared origin, and
  reports a verdict with an evidence score from 0 to 100. Seed replay,
  arithmetic feasibility, duplication, distribution, digit, biological
  plausibility, figure consistency and metadata evidence are combined
  with family caps. New labels use the `authenticity:` prefix. New
  Action outputs are `authenticity-verdict` and `authenticity-score`.
  The JSON report gains an `authenticity` object, with `enabled: false`
  when the check is off. Existing config files remain valid, and
  existing labels and reproducibility scoring are unchanged.

## [1.1.0] - 2026-07-29

### Added

- AI-assisted observations now support Anthropic (Claude) and Google
  Gemini alongside OpenAI-compatible providers. `ai-provider` accepts a
  comma-separated priority list (`openai-compatible`, `anthropic`,
  `gemini`); if the first provider has no key configured or its call
  fails after its own retries, BioTrace automatically falls through to
  the next one.
- Automatic model discovery: `ai-model` is now optional for every
  provider. When left blank, BioTrace fetches the provider's current
  model list and picks a sensible default via a per-provider heuristic
  (excluding embedding/audio/vision-only and unpinned experimental
  variants), avoiding a hardcoded model name the provider later renames
  or retires. A model set via `ai-model` applies only to the primary
  provider — fallback providers always auto-discover their own model,
  since a model identifier from one provider is never valid for
  another.
- Providers after the first are picked up via conventional environment
  variable names (`BIOTRACE_OPENAI_API_KEY`, `BIOTRACE_ANTHROPIC_API_KEY`,
  `BIOTRACE_GEMINI_API_KEY`) rather than additional `action.yml` inputs,
  set directly in the workflow's `env:` block. The existing `ai-key-env`
  input continues to name the primary provider's key and defaults to
  `BIOTRACE_AI_API_KEY`, unchanged.
- The JSON report gains `ai.provider`, recording which provider actually
  produced the result.
- Documented AI configuration in a new `docs/configuration.md#ai-configuration`
  section, previously the only schema block without dedicated docs.

### Changed

- `ai-enabled: auto` now resolves to enabled if _any_ provider in the
  resolved priority list has a usable key, not only the primary's.
- `config.ai.provider` accepts a single provider name or an ordered
  array; `config.ai.api_key_env` (already unused) has been removed from
  the schema — a config file that still sets it will now fail
  validation with a clear "unrecognized key" error rather than being
  silently ignored.
- Internal: extracted the exponential-backoff/retry loop shared by all
  three AI provider adapters into `src/ai/http-retry.ts`.

## [1.0.3] - 2026-07-28

### Changed

- Renamed the `action.yml` Marketplace listing from `BioTrace` to
  `BioTrace Action` — plain `BioTrace` collided with an existing GitHub
  organization name and was rejected by the Marketplace publish flow
  ("Name must be unique"). This only affects the Marketplace listing
  title; the repository, `uses: rotsl/biotrace@v1` reference, and all
  other naming are unchanged.

## [1.0.2] - 2026-07-28

### Fixed

- Finding-derived labels (`metadata:duplicate-samples`, `claim:unsupported`,
  `figure:stale`, etc.) were only ever added, never removed once the
  underlying finding stopped applying — e.g. fixing a duplicate
  `sample_id` in a follow-up commit left the stale
  `metadata:duplicate-samples` label on the PR indefinitely, alongside
  the newly-added `metadata:valid`. Only the two exclusive label groups
  (`biotrace:*` overall status, `reproducibility:*` score) were being
  cleaned up this way. Found in the same real-repository test as 1.0.1,
  by fixing the duplicate and confirming the label list on the follow-up
  run. Every run now removes any managed label outside the two exclusive
  groups that isn't backed by a current finding, before applying the
  current set.

## [1.0.1] - 2026-07-28

### Fixed

- Labels and PR comments were never actually written on a real, separate
  consumer repository — `checkWritePermissions()` gated both on
  `octokit.rest.repos.get().data.permissions.push`, which reflects the
  caller's collaborator role, not the workflow's granted `GITHUB_TOKEN`
  scopes. For the automatic Actions token this is essentially always
  falsy, so the check silently (no warning logged) skipped both
  every time, even with `permissions: pull-requests: write, issues:
write` correctly set in the consuming workflow. Found by testing
  `rotsl/biotrace@v1` from an actual separate repository rather than
  only the self-test workflow (`uses: ./`) inside this repo, which never
  exercised this path realistically.
- Fix: removed the pre-flight permission check entirely. Labels and
  comments are now always attempted when running on a PR; the existing
  per-call error handling in `src/github/labels.ts` and
  `src/github/comments.ts` (`core.warning`, no throw) already degrades
  gracefully when access is genuinely unavailable, e.g. a real fork PR.
  `src/github/permissions.ts` removed as dead code.

## [1.0.0] - 2026-07-28

### Added

- Metadata (CSV/TSV) validation: required columns, non-null constraints,
  uniqueness, allowed values, minimum group size.
- Streaming FASTA validation: alphabet checks, duplicate IDs, empty
  sequences/IDs, length limits.
- Streaming FASTQ validation: 4-line record structure, quality/sequence
  length matching, truncated-record detection.
- Lineage tracing between inputs, code, outputs, environment, and claims,
  with configurable severities.
- Numerical claim verification against CSV/TSV evidence files, with
  `==`, `!=`, `>`, `>=`, `<`, `<=`, `in`, `not_in`, `matches` operators.
- Figure provenance via `.biotrace.json` sidecars with SHA-256 input/
  environment hash verification.
- Transparent, weighted reproducibility scoring (0-100) with Python/R
  environment, lockfile, dependency-constraint, seed, entrypoint, and
  container detection.
- Auto-managed, namespaced, exclusive-group PR labels.
- A single persistent, update-in-place PR comment plus a step summary.
- JSON report output (`schemas/biotrace-report.schema.json`).
- Optional, bring-your-own-key AI-assisted observations via an
  OpenAI-compatible provider, advisory-only and never affecting
  deterministic checks or the reproducibility score.
- Security model: path traversal and symlink escape protection, secret
  redaction before display or AI transmission, no execution of untrusted
  repository code, graceful degradation on missing write permissions,
  fork-PR-safe (AI automatically skipped when secrets are unavailable).
- User-facing documentation site (`docs/`, built with MkDocs Material),
  published to GitHub Pages via a manually-triggered "Deploy docs"
  workflow.

### Fixed

- `escMd()` (Markdown escaping for PR comments) now escapes backslashes
  before escaping backticks/asterisks, so a leading backslash in a
  finding or claim message can no longer neutralise the following escape
  and open an unintended code span in the posted comment.
- Symlink-escape protection in `safeReadFile`/`safeFileExists` was dead
  code (checked `isSymbolicLink()` on a `statSync` result, which always
  follows symlinks); now uses `lstatSync` plus a realpath comparison so
  it actually rejects symlinks that resolve outside the workspace.
- FASTA/FASTQ glob matching was resolving against `process.cwd()`
  instead of the configured workspace.
- Coverage thresholds (statements/branches/functions/lines) were declared
  in a shape Vitest silently ignored, so `npm run test:coverage` always
  passed regardless of actual coverage.
- Label colour overrides (`labels.colours`) were never applied — the
  code looked up colours by full label name instead of by category.

### Changed

- Dropped the `@actions/glob` dependency; FASTA/FASTQ glob matching now
  uses Node's built-in `fs.promises.glob()`. This removes a
  brace-expansion/minimatch advisory that had no fix compatible with the
  project's bundler (see below) and raises the minimum Node version to 22.
- Upgraded `zod` 3→4, `js-yaml` 4→5, `eslint` 9→10, `vitest`/
  `@vitest/coverage-v8` 2→4, `typescript` 5→6, `@types/node` 20→26,
  `globals` 15→17, and `@vercel/ncc` 0.38→0.44.
- `@actions/core` and `@actions/github` stay pinned to `^1.10.1`/`^6.0.0`:
  their current majors ship pure ESM only, which `@vercel/ncc` (the
  bundler producing the committed `dist/index.js`) cannot resolve. Newer
  `ncc` versions don't fail the build on this — they silently substitute
  a stub that only throws once the affected code path runs, so a green
  `npm run build`/test suite doesn't guarantee a working bundle. Verify
  the bundle with `grep webpackMissingModule dist/index.js`.
- CI's Node version bumped from 20 to 22 to match the `fs.promises.glob`
  requirement above.

[1.4.0]: https://github.com/rotsl/biotrace/releases/tag/v1.4.0
[1.3.0]: https://github.com/rotsl/biotrace/releases/tag/v1.3.0
[1.2.0]: https://github.com/rotsl/biotrace/releases/tag/v1.2.0
[1.1.0]: https://github.com/rotsl/biotrace/releases/tag/v1.1.0
