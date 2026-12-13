---
name: haxgha-preflight
description: Configure HaxGHA preflight in GitHub Actions workflows to select jobs by changed paths or explicit overrides.
---

# HaxGHA Preflight

Use the reusable workflow `Haxrox/HaxGHA/.github/workflows/reuse-preflight.yml@preflight-v1` to calculate workflow-level path filters. Read `docs/reuse-preflight.md` for full inputs and outputs.

- Configure `jobs` as a YAML or JSON map of stable keys to `filters` and optional boolean `override`.
- Add `needs: preflight` to dependent jobs and evaluate `needs.preflight.outputs.jobs` with `fromJSON(...)`. Use `should-run` for a single overall gate.
- Keep configured keys identical to the keys consumed by jobs. An empty configuration makes `should-run` true.
- Default behavior skips redundant CI for PR merge pushes to `main`; customize `target-branches` or disable this with `skip-pr-merge-to-target` when needed.
- The reusable workflow grants `contents: read` and `pull-requests: read`. If using `actions/preflight@preflight-v1` directly, check out the repository first and provide a token with suitable read permissions.
- Pin component references to a release tag selected by the repository.
