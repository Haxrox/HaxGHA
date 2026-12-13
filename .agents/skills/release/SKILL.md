---
name: haxgha-release
description: Configure HaxGHA reusable semantic version release workflows and attach workflow artifacts.
---

# HaxGHA Release

Use `Haxrox/HaxGHA/.github/workflows/reuse-release.yml@release-v1` for semantic version tags and GitHub Releases. Read `docs/reuse-release.md` before configuring inputs.

- Set required `bump` to `major`, `minor`, or `patch`; optionally set `version-prefix`, `version-separator`, and `ref`.
- Grant the caller release job `contents: write`.
- If attaching build outputs, upload them in the same workflow run (for example via `actions/release-artifact`) and pass artifact names or digests as JSON arrays.
- Consume outputs such as `new-tag`, `major-tag`, `release-url`, and `commit-sha` through `needs.<job>.outputs.*`.
- Ensure the release trigger and conditions match the intended release policy.
- Pin workflow and action references to the selected release tags.
