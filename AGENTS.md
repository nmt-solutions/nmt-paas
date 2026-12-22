# Agent instructions

## Code quality

- Write simple, human-readable code that is easy to debug and edit.
- Use descriptive names, focused functions, and straightforward control flow.
- Keep one statement per line. Use multiline formatting for functions, control flow, and complex expressions instead of compressing code into dense one-liners.
- Separate functions and logical groups of statements with blank lines so the code is easy to scan. Keep closely related statements together.
- Prefer explicit intermediate steps when they make behavior easier to understand or inspect in a debugger.
- Explain non-obvious intent and tradeoffs in comments.
- Follow the existing module conventions and keep changes focused on the requested task.
- Format changed files with the repo's Prettier configuration and verify them with `prettier --check`. Scope formatting to the files being changed.
- Before completing code changes, run `npm run lint` and `npm run check-types` from the repo root. Fix failures introduced by the changes and report any remaining failures or checks that could not run.

## Agent skills

### Effect

Before writing Effect code, read `node_modules/effect/AGENTS.md` completely.
Follow the relevant links and consult the pinned source in
`node_modules/effect/src` for APIs the guide does not cover.

### Issue tracker

Track issues and specs in GitHub Issues for `nmt-solutions/nmt-paas`.
Before issue operations, read `docs/agents/issue-tracker.md`.

### Triage labels

Use the five default triage labels.
Before triage, read `docs/agents/triage-labels.md`.

### Domain docs

Use single-context domain docs shared across all apps and packages.
Before exploring the codebase, read `docs/agents/domain.md`.
