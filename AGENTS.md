# Rules for agents

- Read [`docs/design.md`](docs/design.md) before changing behaviour. It replaces `PRD.md` where they disagree.
- The Python side never scales or schedules.
- `static/js/engine/` has no DOM access and no dependencies.
- No front-end build step.
- Recipe text is untrusted. Never render it as HTML.
- Tests never call a live site or a live AI model.
