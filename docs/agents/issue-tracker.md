# Issue tracker: GitHub

Issues and specs live in GitHub Issues for `nmt-solutions/nmt-paas`.
Use the `gh` CLI from this repo.

Before the first issue creation each session, verify the target with
`gh repo view --json nameWithOwner`. The target must be
`nmt-solutions/nmt-paas`; use `--repo nmt-solutions/nmt-paas` when needed.

## Conventions

- Create: `gh issue create --title "..." --body-file <path>`.
  Write multiline bodies to a temporary file and pass its path.
- Read: `gh issue view <number> --json number,title,body,labels,comments`.
- List: `gh issue list --state open --json number,title,body,labels,comments`.
  Add label and state filters as needed.
- Comment: `gh issue comment <number> --body-file <path>`.
- Label: `gh issue edit <number> --add-label "..."` or `--remove-label "..."`.
- Close: post the explanation as a comment, then `gh issue close <number>`.
  Comment separately even when the issue is already closed.
- Sub-issues: create with `gh issue create --parent <parent> ...`,
  or link with `gh issue edit <parent> --add-sub-issue <child>`.
  If unavailable, add `Part of #<parent>` to the child and link it
  in the parent's task list.
- Dependencies: use `gh issue edit <child> --add-blocked-by <blocker>`.
  If unavailable, put `Blocked by: #<number>, #<number>` at the top
  of the child body. An issue is unblocked when every blocker is closed.
- Count open native blockers:
  `gh api repos/nmt-solutions/nmt-paas/issues/<number> --jq .issue_dependencies_summary.blocked_by`.

When a skill says "publish to the issue tracker", create a GitHub issue.
When it says "fetch the relevant ticket", read the referenced issue.

## Pull requests as a triage surface

**PRs as a request surface: no.**

## Wayfinding operations

For `/wayfinder`, the map is one issue labelled `wayfinder:map`,
containing Notes, Decisions-so-far, and Fog.

- Child tickets are sub-issues of the map, labelled
  `wayfinder:<type>`: research, prototype, grilling, or task.
  Use the task-list fallback above when sub-issues are unavailable.
- Frontier: consider open children in map order; choose the first
  with no open blockers and no assignee.
- Claim before work: `gh issue edit <number> --add-assignee @me`.
- Resolve: comment with the answer, close the child, and append
  a brief finding and link to the map's Decisions-so-far.
