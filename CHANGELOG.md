## 1.9.0 (2026-06-09)

* feat(mcp): explicit merge/overwrite write contract + preserved/clobbered report (#14) ([747069b](https://github.com/B0llerwagen/agent-config-sync/commit/747069b)), closes [#14](https://github.com/B0llerwagen/agent-config-sync/issues/14)

## 1.8.0 (2026-06-09)

* feat(sync): plan export/replay, declarative filters, parallel multi-target exec (#13) ([490df9e](https://github.com/B0llerwagen/agent-config-sync/commit/490df9e)), closes [#13](https://github.com/B0llerwagen/agent-config-sync/issues/13)

## 1.7.0 (2026-06-09)

* feat: doctor --fix, symlink health guard, and instruction/settings conflict-surface (#12) ([6a89ffe](https://github.com/B0llerwagen/agent-config-sync/commit/6a89ffe)), closes [#12](https://github.com/B0llerwagen/agent-config-sync/issues/12)

## <small>1.6.1 (2026-06-09)</small>

* fix: harden round-2 features per multi-agent code review (30 findings) (#11) ([854b780](https://github.com/B0llerwagen/agent-config-sync/commit/854b780)), closes [#11](https://github.com/B0llerwagen/agent-config-sync/issues/11) [7-#10](https://github.com/7-/issues/10)

## 1.6.0 (2026-06-09)

* feat(status): machine-readable --json report + --exit-code CI drift gate (#10) ([27a3c48](https://github.com/B0llerwagen/agent-config-sync/commit/27a3c48)), closes [#10](https://github.com/B0llerwagen/agent-config-sync/issues/10)

## 1.5.0 (2026-06-09)

* feat(sync): serialize writing runs with a project-scoped lock (#9) ([03d2a9c](https://github.com/B0llerwagen/agent-config-sync/commit/03d2a9c)), closes [#9](https://github.com/B0llerwagen/agent-config-sync/issues/9)

## 1.4.0 (2026-06-09)

* feat(mcp): first-class sse transport + lossless unknown-field passthrough (#8) ([3889885](https://github.com/B0llerwagen/agent-config-sync/commit/3889885)), closes [#8](https://github.com/B0llerwagen/agent-config-sync/issues/8)

## 1.3.0 (2026-06-09)

* feat(mcp): validate MCP servers before write, skip malformed ones (#7) ([0bfb7f2](https://github.com/B0llerwagen/agent-config-sync/commit/0bfb7f2)), closes [#7](https://github.com/B0llerwagen/agent-config-sync/issues/7)

## <small>1.2.2 (2026-06-09)</small>

* fix(cli): report the CLI version, not the monorepo root version (#6) ([269305c](https://github.com/B0llerwagen/agent-config-sync/commit/269305c)), closes [#6](https://github.com/B0llerwagen/agent-config-sync/issues/6)
* ci: drop windows from test matrix, remove dead preview workflow (#5) ([e52e179](https://github.com/B0llerwagen/agent-config-sync/commit/e52e179)), closes [#5](https://github.com/B0llerwagen/agent-config-sync/issues/5)

## <small>1.2.1 (2026-06-09)</small>

* docs: delete legacy Chinese specs (prd.md, ai-tools.md) and repoint refs ([9fcf661](https://github.com/B0llerwagen/agent-config-sync/commit/9fcf661))
* docs: overhaul README (feature-complete + demo) (#3) ([a315172](https://github.com/B0llerwagen/agent-config-sync/commit/a315172)), closes [#3](https://github.com/B0llerwagen/agent-config-sync/issues/3)
* fix(adapters): never drop skills/commands on malformed frontmatter (#4) ([8dd2fe1](https://github.com/B0llerwagen/agent-config-sync/commit/8dd2fe1)), closes [#4](https://github.com/B0llerwagen/agent-config-sync/issues/4)
* Merge pull request #2 from B0llerwagen/refactor/english-only ([b004bfb](https://github.com/B0llerwagen/agent-config-sync/commit/b004bfb)), closes [#2](https://github.com/B0llerwagen/agent-config-sync/issues/2)
* Merge remote-tracking branch 'origin/main' into refactor/english-only ([3949b44](https://github.com/B0llerwagen/agent-config-sync/commit/3949b44))
* chore: remove non-essential content (dev artifacts, scaffolding, dead code) ([61eb42e](https://github.com/B0llerwagen/agent-config-sync/commit/61eb42e))
* refactor: make acs strictly English-only (remove Chinese/zh) ([245a549](https://github.com/B0llerwagen/agent-config-sync/commit/245a549))

## 1.2.0 (2026-06-09)

* Merge pull request #1 from B0llerwagen/feat/expand-tool-coverage ([620aab8](https://github.com/B0llerwagen/agent-config-sync/commit/620aab8)), closes [#1](https://github.com/B0llerwagen/agent-config-sync/issues/1)
* feat: add `acs doctor` health/diagnostic command ([a03ef4f](https://github.com/B0llerwagen/agent-config-sync/commit/a03ef4f))
* feat: add `acs hooks` (git-hook + .gitignore onboarding automation) ([f432ae8](https://github.com/B0llerwagen/agent-config-sync/commit/f432ae8))
* feat: add `acs skill` catalog (list / suggest / install) ([9525471](https://github.com/B0llerwagen/agent-config-sync/commit/9525471))
* feat: add Gemini CLI, VS Code, and GitHub Copilot adapters ([7696a86](https://github.com/B0llerwagen/agent-config-sync/commit/7696a86))
* feat: monorepo module targets — replicate instructions into module dirs ([4980d63](https://github.com/B0llerwagen/agent-config-sync/commit/4980d63))

## 1.1.0 (2026-06-08)

* feat: add brand logo and wire it through README, favicon, and PWA icons ([2667cec](https://github.com/B0llerwagen/agent-config-sync/commit/2667cec))

## 1.0.0 (2026-06-08)

* chore: import base sources (MIT-licensed) ([2bbb95b](https://github.com/B0llerwagen/agent-config-sync/commit/2bbb95b))
* chore: keep package private and disable npm publishing ([a172ad1](https://github.com/B0llerwagen/agent-config-sync/commit/a172ad1))
* chore: remove husky git hooks (commitlint + pre-push) ([195143c](https://github.com/B0llerwagen/agent-config-sync/commit/195143c))
* chore: remove stale OG image pending rebranded replacement ([2363295](https://github.com/B0llerwagen/agent-config-sync/commit/2363295))
* refactor: rebrand project to acs ([6329c9c](https://github.com/B0llerwagen/agent-config-sync/commit/6329c9c))
* feat: discover all Claude MCP sources + show account connectors with Codex hints ([b5e142b](https://github.com/B0llerwagen/agent-config-sync/commit/b5e142b))
* feat: guided interactive UI and end-user-friendly README ([1aa3227](https://github.com/B0llerwagen/agent-config-sync/commit/1aa3227))
* feat: overview-first UI with directional per-item sync and converge mode ([5311444](https://github.com/B0llerwagen/agent-config-sync/commit/5311444))
* feat: per-surface card dashboard (no wide table, word-safe item grid) ([b24371f](https://github.com/B0llerwagen/agent-config-sync/commit/b24371f))
* feat: polish the dashboard (cards, badges, mismatch tree) + clack navigation ([7f497d6](https://github.com/B0llerwagen/agent-config-sync/commit/7f497d6))
* feat: sync instructions and settings across Codex and Claude Code ([7292d74](https://github.com/B0llerwagen/agent-config-sync/commit/7292d74))

# Changelog

All notable changes to this project will be documented in this file.

This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html)
and the changelog is generated from [Conventional Commits](https://www.conventionalcommits.org/).
