---
name: haxgha-ci-gate
description: Add the HaxGHA reusable CI Gate to summarize upstream job outcomes into one required branch protection check.
---

# HaxGHA CI Gate

Use `Haxrox/HaxGHA/.github/workflows/reuse-ci-gate.yml@ci-gate-v1` as the final job in a CI workflow. Read `docs/reuse-ci-gate.md` for details.

```yaml
ci-gate:
  name: CI Gate
  needs: [lint, test]
  if: ${{ always() }}
  uses: Haxrox/HaxGHA/.github/workflows/reuse-ci-gate.yml@ci-gate-v1
  with:
    job-results: ${{ toJSON(needs) }}
```

Always include `if: ${{ always() }}` so the gate runs after failures and cancellations. Typically pass all relevant upstream jobs through `needs` and `toJSON(needs)`. The workflow discovers jobs through the Actions API and accepts `job-results` as fallback. It exposes `status`, `failed-count`, `duration`, and `jobs`. Required permissions are `actions: read` and `contents: read`. For step-level integration use `actions/ci-gate`, passing a token and job results as appropriate. Pin to the chosen release tag.
