# Rules for agents

- Read [`docs/design.md`](docs/design.md) before changing behaviour. It replaces `PRD.md` where they disagree.
- The Python side never scales or schedules.
- `static/js/engine/` has no DOM access and no dependencies.
- No front-end build step.
- Recipe text is untrusted. Never render it as HTML.
- Run `scripts/test.sh` before you push. It runs the Python and JavaScript tests; both must pass.
- Pages load scripts and styles only from `static/`, never from another site.
- Tests never call a live site or a live AI model.
