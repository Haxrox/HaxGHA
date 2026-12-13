---
name: haxgha-release-version-calculate
description: Calculate the next semantic release tag with HaxGHA's release-version-calculate action and pass it through a release workflow.
---

# HaxGHA Release Version Calculate

Use `Haxrox/HaxGHA/actions/release-version-calculate@release-v1` in a regular workflow job to calculate a release tag. Read [`docs/release-version-calculate.md`](../../../docs/release-version-calculate.md) for the action's inputs, outputs, and versioning behavior.

- Check out the repository with tags available (`fetch-depth: 0`) before using the action.
- Set `bump` to `major`, `minor`, or `patch`; optionally set `version-prefix` and `version-separator`.
- Use `steps.<id>.outputs.new-tag` for the full calculated tag. The action calculates a version only; it does not tag a commit or create a GitHub Release.
- If source files need the new version, update them and push the resulting commit after calculation. Pass that commit as `ref` and the calculated tag as `release-tag` to `reuse-release.yml`.
- Pin the action and reusable workflow to the selected release tags.
