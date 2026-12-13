---
name: haxgha-preflight-gate
description: Gate individual jobs or matrix legs using the JSON job decisions emitted by HaxGHA preflight.
---

# HaxGHA Preflight Gate Action

Use `Haxrox/HaxGHA/actions/preflight-gate@preflight-v1` in a step when a job or matrix leg needs a preflight decision.

```yaml
- id: gate
  uses: Haxrox/HaxGHA/actions/preflight-gate@preflight-v1
  with:
    jobs: ${{ needs.preflight.outputs.jobs }}
    job-key: CI.test-${{ matrix.target }}
    fallback-key: CI.test
```

Gate expensive work with `if: ${{ steps.gate.outputs.run == 'true' }}`. `jobs` defaults to `{}`; empty maps allow running by default. Set `default-when-empty: 'false'` to change that behavior. `fallback-key` is used only when the primary key is absent. Outputs are `run` and `matched-key`. Ensure the producer configuration uses keys consistent with the primary/fallback keys. Pin to the chosen release tag.
