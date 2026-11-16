# Domain docs

Layout: single-context, shared across all apps and packages.

## Before exploring

- Read `GLOSSARY.md` at the repo root, if present.
- Read decisions in `docs/adr/` relevant to the area being explored.

If these files or directories are absent, proceed silently.
Create them lazily through `/domain-modeling` when a term or decision
is resolved.

## File structure

- `GLOSSARY.md`: shared domain vocabulary.
- `docs/adr/`: architectural decision records.

## Use the glossary's vocabulary

Use defined domain terms in issue titles, proposals, hypotheses,
and test names. Respect distinctions and avoided synonyms recorded
in the glossary.

When a needed concept is missing, reconsider whether it belongs
to the domain or note the gap for `/domain-modeling`.

## Surface ADR conflicts

When a proposal contradicts an existing ADR, identify the decision
and explain why reopening it may be justified.
