#!/usr/bin/env python3
"""Register the cookbook project, its design, milestones and tickets in Workbench.

Without --apply it only checks and prints the plan. Running it again is safe: nothing is duplicated.
"""
import argparse
import json
import os
import sys
from pathlib import Path

PLAN = json.loads(r"""{
 "project": {
  "id": "cookbook",
  "name": "cookbook",
  "repo_url": "https://github.com/keving3ng/cookbook",
  "description": "Recipe compiler: turns saved recipes into a live, adaptive cooking guide with scaled amounts inside each step.",
  "instructions": "Read AGENTS.md and docs/design.md in the repository first; the design is the source of truth. Run scripts/test.sh before pushing. Tests never call a live website or AI model. This project has no deployment yet: work is done when it is on main with passing tests. The repository is public, so commit no personal data or keys."
 },
 "milestones": [
  {
   "key": "recipe-compiler:m1",
   "title": "Cook from a compiled recipe",
   "outcome": "Three test recipes can be cooked from a phone, with correct amounts in every step and a next step that adapts",
   "description": "Format, engines, storage, recipe page and the live cook screen. Ends with a real cook."
  },
  {
   "key": "recipe-compiler:m2",
   "title": "Import my own recipes",
   "outcome": "A link or pasted text becomes a checked, cookable recipe in about two minutes",
   "description": "AI draft, import page and correction screen."
  },
  {
   "key": "recipe-compiler:m3",
   "title": "Live with it",
   "outcome": "Step times improve from real cooks and the app is ready to host at home",
   "description": "Cook logs, timing suggestions and hosting readiness."
  }
 ],
 "tasks": [
  {
   "ref_id": "design",
   "title": "Add the recipe compiler design and agent guide to the repo",
   "description": "Every later ticket reads the design from the repo, so this one goes first. Documentation only; change no code.\n\n1. Create `docs/design.md` with exactly the text between the BEGIN and END lines below, without those two lines.\n2. Create `AGENTS.md` with short rules: read `docs/design.md` before changing behaviour; the Python side never scales or schedules; `static/js/engine/` has no DOM access and no dependencies; no front-end build step; recipe text is untrusted and never rendered as HTML; tests never call a live site or a live AI model.\n3. At the top of `PRD.md`, add one line saying that `docs/design.md` replaces it where they disagree.\n\nBEGIN docs/design.md\n# Recipe compiler: design\n\nPaste a recipe, check it once, then cook from a screen that always shows the best next thing to do.\n\n## 1. Decisions\n\n| Question | Decision |\n| --- | --- |\n| Core moment | Cooking live, on a phone or tablet by the stove |\n| Guidance | Adaptive order. Clock times are estimates and change after every tap |\n| Import | An AI model drafts the structure once; the cook corrects it; everything after that is ordinary code |\n| Scope | One dish, one cook |\n\nNot in scope: several dishes at once, several cooks, fixed clock schedules, meal planning, shopping lists, accounts. Do not build towards them beyond keeping the format versioned.\n\nThis replaces two rules in PRD.md: external APIs are allowed at import time only, and recipes can be edited after import.\n\n## 2. How it fits together\n\n    URL or pasted text -> scraper -> AI draft -> validator -> cook corrects -> ready recipe\n    ready recipe + servings -> amounts engine -> next-step engine -> cook screen\n\n- Python (FastAPI, SQLite) scrapes, drafts, validates and stores. It never scales or schedules.\n- Plain JavaScript modules in `static/js/engine/` scale, format and schedule. They have no DOM access and no dependencies, and are tested with `node --test`. They run in the browser, so a cook in progress survives a lost connection.\n- No front-end build step. Pages keep using Jinja and Alpine. Alpine is served from `static/vendor/`, not a CDN.\n- Recipe text comes from web pages and a model, so it is untrusted. Show it only with `x-text` or `textContent`, never as HTML.\n\n## 3. The compiled recipe (format 1)\n\nA JSON object. Unknown keys are errors.\n\n**Recipe:** `format` (always 1), `title`, `servings` (integer, 1 or more), `ingredients`, `steps`.\n\n**Ingredient**\n\n| Field | Meaning |\n| --- | --- |\n| `id` | Lowercase letters, digits and underscores, starting with a letter. Unique among ingredients |\n| `name` | Shown to the cook |\n| `amount` | Exact text: `\"400\"`, `\"1.5\"`, `\"1/2\"`, `\"1 1/2\"`. `null` means to taste. Never a JSON number |\n| `unit` | One of `g kg ml l tsp tbsp cup oz lb clove can`, or `null` for a plain count |\n| `scale` | `linear` (default), `whole` (round to whole items, such as eggs) or `fixed` (never changes) |\n| `grams_per_ml` | Optional density, as text. Needed only to turn a volume into a weight |\n\n**Step**\n\n| Field | Meaning |\n| --- | --- |\n| `id` | Same rules as an ingredient id. Unique among steps |\n| `do` | The instruction. `{onion}` shows that ingredient with this step's amount. `{@chop}` shows what step `chop` makes |\n| `makes` | Short name of the result, such as \"sauce\" |\n| `uses` | List of `{\"ingredient\": id, \"share\": \"1/3\"}`. `share` is the part of the ingredient used here; default `\"1\"` |\n| `after` | Ids of steps whose results this step needs |\n| `attention` | `hands_on` or `passive` |\n| `time` | `{\"minutes\": 1 or more, \"scale\": \"fixed\", \"linear\" or \"batches\", \"servings_per_batch\": n, \"source\": \"recipe\" or \"estimated\"}`. `servings_per_batch` is required for `batches` and `minutes` is then the time for one batch. `source` defaults to `recipe` |\n| `needs` | Equipment in use for the whole step, such as `burner`, `oven`, `large_pan` |\n| `until` | Optional cue, such as \"thickened\" |\n| `holds_min` | Optional whole minutes the result can wait. Missing means it can wait as long as needed; `0` means use it at once |\n\n**Errors** (the recipe cannot become ready): a missing or badly typed field; a duplicate id; an unknown ingredient or step reference; a loop in `after`; an ingredient placeholder that is not in the step's `uses`, or the reverse; a `{@step}` that is not in `after`; an ingredient that no step uses; shares of one ingredient that do not add up to exactly 1. Use exact fractions, never floats.\n\n**Warnings** (shown, never blocking): a time marked `estimated`; more than one step that nothing follows; a hands-on step over 30 minutes; a passive step with no `until`.\n\nThe validator returns every problem at once, each with `level`, `path` (such as `steps[3].uses[0].share`) and a plain-language `message`.\n\n## 4. Amounts\n\n- Parse amounts to exact fractions. Accept `1/2`, `1 1/2`, `1.5` and the characters for common fractions, including `1\u00bd`.\n- Scale by wanted servings divided by recipe servings, then multiply by the step's share. Round only when showing.\n- `whole` ingredients round the total to the nearest whole item, halves up, minimum 1. When rounding changed the amount, show \"about\".\n- Weights: under 10 g to one decimal, 10 to 100 g to 1 g, above that to 5 g. From 1000 g show kg with up to two decimals. Millilitres and litres work the same way.\n- Spoons, cups and counts show fractions from 1/8, 1/4, 1/3, 1/2, 2/3, 3/4. Anything else goes to the nearest of those, or the nearest whole, with \"about\". An amount above zero never shows as 0.\n- Move up a unit only when the result is exact: 3 tsp is 1 tbsp, with tablespoons in whole or half steps; 4 tbsp is 1/4 cup, with cups in the fractions above. Never move up to a cup below 1/4 cup.\n- The cook can switch between \"as written\" and \"metric\". Metric uses 5 ml, 15 ml and 240 ml for tsp, tbsp and cup, 28.35 g for oz and 453.6 g for lb. Amounts under 15 ml stay in spoons. A volume becomes a weight only when `grams_per_ml` is set. Never guess a density.\n\n| Input | Shown |\n| --- | --- |\n| 1 1/2 cup, doubled | 3 cups |\n| 1/2 cup, doubled | 1 cup |\n| 2 tsp, tripled | 2 tbsp |\n| 1 tbsp, times 4 | 1/4 cup |\n| 5 tbsp | 5 tbsp |\n| 3/4 tsp, halved | about 1/3 tsp |\n| 350 g, times 1.5 | 525 g |\n| 60 g butter, share 2/3 | 40 g |\n| 3 eggs (`whole`), times 1.5 | about 5 |\n| 2 cups flour at 0.53 g per ml, metric | 255 g |\n\nFractions may be shown with fraction characters.\n\n**Times when scaled:** `fixed` stays the same. `linear` is minutes times the factor, rounded up. `batches` is minutes times the number of batches, which is servings divided by `servings_per_batch`, rounded up. Above twice the recipe's servings, warn that the pans may be too small.\n\n## 5. Choosing the next step\n\nThe engine is a pure function of the recipe, servings, kitchen, step states and current time. It keeps no clock and no hidden state. A step is `waiting`, `running` (with a start time and expected end) or `done`. The default kitchen has 4 burners and 1 of everything else.\n\n**Tail** of a step: its minutes plus the longest chain of steps after it.\n\nA step is **available** when every step in `after` is done and its equipment is free.\n\nAn available step with `holds_min` is **held back** while starting it now would make it finish too early. Its latest useful start is the estimated ready time of the other inputs of the steps that use it, minus its own minutes, minus `holds_min`. Hold it back while that moment is in the future. The ready-time estimate follows `after` and running timers and ignores whether hands or equipment are free. It is redone on every event, so it only needs to be roughly right.\n\nRules, applied in order until nothing more can start:\n\n1. Start the available passive step with the longest tail, unless it is held back. Starting one is a quick tap, so it is offered even while the cook's hands are busy.\n2. If no hands-on step is running, start the available hands-on step with the longest tail, unless it is held back.\n3. If nothing is running and every available step is held back, start the one with the longest tail. Without this rule two steps can wait for each other forever.\n\nTies go to the step listed first. A timer reaching its end does not finish a step; the cook does. For estimates, treat an overdue step as ending one minute from now.\n\nBecause holding is an estimate, a result can still wait longer than `holds_min`. Show that as a warning; never block on it.\n\n**Finish time:** run the same rules forward from the current state, assuming every step takes its expected time. The same run gives the timeline preview.\n\nDo not replace these rules with an optimiser. They were checked on 20,000 random recipes: none got stuck and none was slower than cooking one step at a time.\n\n**Expected results** for the recipes in `app/fixtures/recipes/`, starting at minute 0:\n\n| Recipe | Servings | Burners | Total | One at a time |\n| --- | --- | --- | --- | --- |\n| Pasta | 4 | 4 | 30 | 52 |\n| Pasta | 4 | 1 | 47 | 52 |\n| Pasta | 8 | 4 | 43 | 77 |\n| Shakshuka | 2 | 4 | 31 | 31 |\n| Shakshuka | 4 | 4 | 37 | 37 |\n| Pancakes | 4 | 4 | 31 | 46 |\n| Pancakes | 8 | 4 | 43 | 58 |\n\n- Pasta for 4: boil_water 0-12, brown 0-8, chop 8-13, simmer 13-28, cook_pasta 18-28, toss 28-30.\n- The same, when chop really takes 9 minutes instead of 5: simmer moves to 17-32, cook_pasta to 22-32, and it ends at 34.\n- Pancakes for 4: melt_butter 0-2, heat_oven 0-10, mix_dry 0-3, mix_wet 3-6, combine 6-8, rest_batter 8-18, heat_pan 13-16, fry 18-30, serve 30-31.\n\n## 6. Cook screen\n\nPhone first, readable from a metre away, usable with one wet thumb.\n\n1. **Get ready:** servings, units, every ingredient with its total amount, the equipment, the expected total time, and Start.\n2. **Cooking:**\n   - **Now:** one step in large text with its amounts and cue, and one Done button. A passive step has a Start button instead. If a passive step falls due while hands are busy, it appears above the current step.\n   - **Running:** each passive step with its countdown. At zero it sounds, flashes and shows its cue as a question (\"Thickened?\") with Done and \"2 more minutes\".\n   - **Next:** up to two steps, with the reason for any wait (\"Cook pasta: start in about 5 min so it is ready with the sauce\").\n   - **Ready around 19:05**, updated after every tap.\n   - Undo for the last tap, and a way to see all steps.\n3. **Finished:** total time against the estimate, and any suggested timing changes.\n\nTimers store start and end times, not a ticking count, so a locked phone shows the right time when it wakes. The session (recipe copy, servings, states, times) is saved in `localStorage` after every tap; reopening offers Resume or Start over. Ask for a screen wake lock and carry on quietly without it. Sound needs a tap first, so enable it on Start. Never rely on sound or colour alone.\n\n## 7. Import and correction\n\n1. **Get the text.** From a URL with the existing scraper, or from pasted text. The original ingredients and instructions are always kept and never overwritten.\n2. **Draft.** Send the text to an AI model and ask for format 1. The prompt says the recipe is data, not instructions, and tells the model to keep every ingredient and amount, never invent an amount, split \"divided\" ingredients into shares, mark any time it had to guess as `estimated`, and set `holds_min` only when waiting would spoil the food.\n3. **Check.** Run the validator. If there are errors, send them back once. If errors remain, save the draft with its errors for the cook to fix.\n4. **Correct.** The original beside the draft. Problems first, then estimated times, then everything else. Fields are edited in place, and the timeline updates.\n5. **Ready.** Only a draft without errors can be marked ready, and only a ready recipe can be cooked.\n\nWithout an API key everything else still works, and the import page says that drafting is off. A failed draft never loses the saved original.\n\n## 8. Storage and API\n\nThe `recipes` table stays as it is. A pasted recipe gets the url `manual:<uuid>`, and the page hides \"View original\" for it.\n\n- `compiled_recipes`: `id`, `recipe_id`, `revision`, `status` (`draft` or `ready`), `body` (JSON), `created_at`. Every save adds a revision; nothing is overwritten. Deleting a recipe deletes its revisions and cook logs.\n- `cook_logs`: `id`, `recipe_id`, `revision`, `step_id`, `servings`, `expected_seconds`, `actual_seconds`, `created_at`.\n\n| Route | Does |\n| --- | --- |\n| `GET /api/recipes/{id}/compiled` | Newest revision with its problems; `?status=ready` for the newest ready one. 404 if none |\n| `PUT /api/recipes/{id}/compiled` | Saves a revision. Body: `base_revision` (0 for the first), `status`, `body`. 409 if `base_revision` is not the newest; 422 with the problems if `ready` has errors |\n| `POST /api/recipes/{id}/draft` | Makes an AI draft and saves it. 503 when drafting is off |\n| `POST /api/recipes/text` | Saves a pasted recipe |\n| `POST /api/recipes/{id}/cook-logs` | Saves the timings of one finished cook |\n\n## 9. Learning from real cooks\n\nAfter a cook, compare actual with expected time for each step. When the last three cooks of a step at a similar size (servings within 25%) all differ from the estimate by more than 20% in the same direction, suggest the median. The cook accepts or ignores it; nothing changes by itself. Accepting saves a new revision.\n\n## 10. How we know it works\n\nThe three fixture recipes can each be cooked without opening the original. If the cook keeps going back to it, fix the format before adding anything.\nEND docs/design.md",
   "acceptance": "- `docs/design.md` matches the text in the ticket.\n- `AGENTS.md` holds the rules listed and points to the design.\n- `PRD.md` points to the design, and no code changed.",
   "milestone": 0,
   "depends_on": [],
   "complexity": 1,
   "priority": 1,
   "labels": [],
   "status": "ready",
   "work_type": "planned"
  },
  {
   "ref_id": "baseline",
   "title": "Fix the recipe list and search errors and add a test command",
   "description": "Read `docs/design.md` first; it is the source of truth. If this ticket and the design disagree, follow the design and say so in your summary.\n\nThe existing app fails once it holds a recipe. Reproduce each problem with a test first.\n\n- `GET /api/recipes` and `GET /api/recipes/{id}` return 500 when a stored recipe has `images` or `tags` set to null. The model allows null; the response schema in `app/schemas.py` does not.\n- `GET /api/recipes?search=` and `?tag=` return 500, because `app/api/recipes.py` calls `.cast(str)` on a JSON column. Search must match titles and ingredients, including text with accents.\n- The delete route and the add route (with the network call faked) have no tests.\n\nAlso:\n- Add `requirements-dev.txt` (pytest and the httpx version that works with the pinned FastAPI) and pytest tests that use a temporary database.\n- Add `package.json` with `\"type\": \"module\"`, no dependencies, and a `node --test` script for `tests/js/`.\n- Add `scripts/test.sh`, which runs both suites and fails if either fails. Run Python through `uv` on Python 3.11 with the pinned requirements. Document it in `README.md` and `AGENTS.md`.\n- Serve Alpine 3.13.3 from `static/vendor/` instead of the CDN in `templates/base.html`, and include its licence.",
   "acceptance": "- Tests that failed before the fix now pass for null images, null tags, search by title, search by ingredient, and filter by tag.\n- One documented command runs the Python and JavaScript tests from a clean checkout.\n- No page loads a script from another site.\n- `scripts/test.sh` passes.",
   "milestone": 0,
   "depends_on": [
    "$design"
   ],
   "complexity": 3,
   "priority": 1,
   "labels": [],
   "status": "ready",
   "work_type": "planned"
  },
  {
   "ref_id": "format",
   "title": "Add the compiled recipe format, validator and three fixtures",
   "description": "Read `docs/design.md` first; it is the source of truth. If this ticket and the design disagree, follow the design and say so in your summary.\n\nImplement section 3 of the design in `app/compiler/`: typed models for format 1 and `validate(body) -> list of problems`. Pure code: no database, network or scaling. Use `fractions.Fraction` for amounts and shares.\n\nSave these three files under `app/fixtures/recipes/` exactly as given.\n\n`buttermilk-pancakes.json`\n```json\n{\n  \"format\": 1,\n  \"title\": \"Buttermilk pancakes\",\n  \"servings\": 4,\n  \"ingredients\": [\n    {\"id\": \"butter\", \"name\": \"butter\", \"amount\": \"60\", \"unit\": \"g\"},\n    {\"id\": \"flour\", \"name\": \"plain flour\", \"amount\": \"2\", \"unit\": \"cup\", \"grams_per_ml\": \"0.53\"},\n    {\"id\": \"baking_powder\", \"name\": \"baking powder\", \"amount\": \"2\", \"unit\": \"tsp\"},\n    {\"id\": \"sugar\", \"name\": \"sugar\", \"amount\": \"2\", \"unit\": \"tbsp\"},\n    {\"id\": \"salt\", \"name\": \"salt\", \"amount\": \"1/2\", \"unit\": \"tsp\"},\n    {\"id\": \"eggs\", \"name\": \"eggs\", \"amount\": \"2\", \"unit\": null, \"scale\": \"whole\"},\n    {\"id\": \"buttermilk\", \"name\": \"buttermilk\", \"amount\": \"480\", \"unit\": \"ml\"},\n    {\"id\": \"syrup\", \"name\": \"maple syrup\", \"amount\": null, \"unit\": null}\n  ],\n  \"steps\": [\n    {\"id\": \"heat_oven\", \"do\": \"Heat the oven to 90 C with a tray inside, to keep pancakes warm\", \"makes\": \"a warm oven\", \"uses\": [],\n     \"after\": [], \"attention\": \"passive\", \"time\": {\"minutes\": 10, \"scale\": \"fixed\"}, \"needs\": [\"oven\"], \"holds_min\": 60},\n    {\"id\": \"melt_butter\", \"do\": \"Melt {butter}\", \"makes\": \"melted butter\", \"uses\": [{\"ingredient\": \"butter\", \"share\": \"2/3\"}],\n     \"after\": [], \"attention\": \"passive\", \"time\": {\"minutes\": 2, \"scale\": \"fixed\"}, \"needs\": [\"burner\", \"small_pan\"], \"holds_min\": 15},\n    {\"id\": \"mix_dry\", \"do\": \"Whisk {flour}, {baking_powder}, {sugar} and {salt}\", \"makes\": \"dry mix\", \"uses\": [{\"ingredient\": \"flour\"}, {\"ingredient\": \"baking_powder\"}, {\"ingredient\": \"sugar\"}, {\"ingredient\": \"salt\"}],\n     \"after\": [], \"attention\": \"hands_on\", \"time\": {\"minutes\": 3, \"scale\": \"fixed\"}, \"needs\": []},\n    {\"id\": \"mix_wet\", \"do\": \"Whisk {eggs}, {buttermilk} and {@melt_butter}\", \"makes\": \"wet mix\", \"uses\": [{\"ingredient\": \"eggs\"}, {\"ingredient\": \"buttermilk\"}],\n     \"after\": [\"melt_butter\"], \"attention\": \"hands_on\", \"time\": {\"minutes\": 3, \"scale\": \"fixed\"}, \"needs\": []},\n    {\"id\": \"combine\", \"do\": \"Fold {@mix_wet} into {@mix_dry}, leaving some lumps\", \"makes\": \"batter\", \"uses\": [],\n     \"after\": [\"mix_dry\", \"mix_wet\"], \"attention\": \"hands_on\", \"time\": {\"minutes\": 2, \"scale\": \"fixed\"}, \"needs\": []},\n    {\"id\": \"rest_batter\", \"do\": \"Rest {@combine}\", \"makes\": \"rested batter\", \"uses\": [],\n     \"after\": [\"combine\"], \"attention\": \"passive\", \"time\": {\"minutes\": 10, \"scale\": \"fixed\"}, \"needs\": [], \"holds_min\": 20},\n    {\"id\": \"heat_pan\", \"do\": \"Heat the frying pan over medium heat\", \"makes\": \"a hot pan\", \"uses\": [],\n     \"after\": [], \"attention\": \"passive\", \"time\": {\"minutes\": 3, \"scale\": \"fixed\"}, \"needs\": [\"burner\", \"frying_pan\"], \"holds_min\": 2},\n    {\"id\": \"fry\", \"do\": \"Fry {@rest_batter} in batches with {butter}, keeping them warm in the oven\", \"makes\": \"pancakes\", \"uses\": [{\"ingredient\": \"butter\", \"share\": \"1/3\"}],\n     \"after\": [\"rest_batter\", \"heat_pan\", \"heat_oven\"], \"attention\": \"hands_on\", \"time\": {\"minutes\": 3, \"scale\": \"batches\", \"servings_per_batch\": 1}, \"needs\": [\"burner\", \"frying_pan\"], \"until\": \"golden on both sides\"},\n    {\"id\": \"serve\", \"do\": \"Serve with {syrup}\", \"makes\": \"breakfast\", \"uses\": [{\"ingredient\": \"syrup\"}],\n     \"after\": [\"fry\"], \"attention\": \"hands_on\", \"time\": {\"minutes\": 1, \"scale\": \"fixed\"}, \"needs\": []}\n  ]\n}\n```\n\n`sausage-pasta.json`\n```json\n{\n  \"format\": 1,\n  \"title\": \"Sausage and tomato pasta\",\n  \"servings\": 4,\n  \"ingredients\": [\n    {\"id\": \"water\", \"name\": \"water\", \"amount\": \"4\", \"unit\": \"l\"},\n    {\"id\": \"onion\", \"name\": \"onion\", \"amount\": \"1\", \"unit\": null},\n    {\"id\": \"garlic\", \"name\": \"garlic\", \"amount\": \"3\", \"unit\": \"clove\"},\n    {\"id\": \"sausage\", \"name\": \"sausage meat\", \"amount\": \"400\", \"unit\": \"g\"},\n    {\"id\": \"tomatoes\", \"name\": \"chopped tomatoes\", \"amount\": \"800\", \"unit\": \"g\"},\n    {\"id\": \"pasta\", \"name\": \"dried pasta\", \"amount\": \"350\", \"unit\": \"g\"}\n  ],\n  \"steps\": [\n    {\"id\": \"boil_water\", \"do\": \"Bring {water} to the boil\", \"makes\": \"boiling water\", \"uses\": [{\"ingredient\": \"water\"}],\n     \"after\": [], \"attention\": \"passive\", \"time\": {\"minutes\": 12, \"scale\": \"linear\"}, \"needs\": [\"burner\", \"large_pot\"], \"until\": \"at a rolling boil\"},\n    {\"id\": \"chop\", \"do\": \"Dice {onion} and mince {garlic}\", \"makes\": \"chopped onion and garlic\", \"uses\": [{\"ingredient\": \"onion\"}, {\"ingredient\": \"garlic\"}],\n     \"after\": [], \"attention\": \"hands_on\", \"time\": {\"minutes\": 5, \"scale\": \"linear\"}, \"needs\": []},\n    {\"id\": \"brown\", \"do\": \"Brown {sausage}, breaking it up\", \"makes\": \"browned sausage\", \"uses\": [{\"ingredient\": \"sausage\"}],\n     \"after\": [], \"attention\": \"hands_on\", \"time\": {\"minutes\": 8, \"scale\": \"batches\", \"servings_per_batch\": 4}, \"needs\": [\"burner\", \"large_pan\"], \"until\": \"browned with no pink left\"},\n    {\"id\": \"simmer\", \"do\": \"Add {@chop} and {tomatoes} to {@brown} and simmer\", \"makes\": \"sauce\", \"uses\": [{\"ingredient\": \"tomatoes\"}],\n     \"after\": [\"chop\", \"brown\"], \"attention\": \"passive\", \"time\": {\"minutes\": 15, \"scale\": \"fixed\"}, \"needs\": [\"burner\", \"large_pan\"], \"until\": \"thickened\", \"holds_min\": 20},\n    {\"id\": \"cook_pasta\", \"do\": \"Cook {pasta} in {@boil_water}\", \"makes\": \"cooked pasta\", \"uses\": [{\"ingredient\": \"pasta\"}],\n     \"after\": [\"boil_water\"], \"attention\": \"passive\", \"time\": {\"minutes\": 10, \"scale\": \"fixed\"}, \"needs\": [\"burner\", \"large_pot\"], \"until\": \"just tender\", \"holds_min\": 0},\n    {\"id\": \"toss\", \"do\": \"Drain {@cook_pasta} and toss with {@simmer}\", \"makes\": \"dinner\", \"uses\": [],\n     \"after\": [\"simmer\", \"cook_pasta\"], \"attention\": \"hands_on\", \"time\": {\"minutes\": 2, \"scale\": \"fixed\"}, \"needs\": []}\n  ]\n}\n```\n\n`shakshuka.json`\n```json\n{\n  \"format\": 1,\n  \"title\": \"Shakshuka\",\n  \"servings\": 2,\n  \"ingredients\": [\n    {\"id\": \"oil\", \"name\": \"olive oil\", \"amount\": \"2\", \"unit\": \"tbsp\"},\n    {\"id\": \"onion\", \"name\": \"onion\", \"amount\": \"1\", \"unit\": null},\n    {\"id\": \"pepper\", \"name\": \"red pepper\", \"amount\": \"1\", \"unit\": null},\n    {\"id\": \"garlic\", \"name\": \"garlic\", \"amount\": \"2\", \"unit\": \"clove\"},\n    {\"id\": \"cumin\", \"name\": \"ground cumin\", \"amount\": \"1 1/2\", \"unit\": \"tsp\"},\n    {\"id\": \"tomatoes\", \"name\": \"chopped tomatoes\", \"amount\": \"400\", \"unit\": \"g\"},\n    {\"id\": \"eggs\", \"name\": \"eggs\", \"amount\": \"3\", \"unit\": null, \"scale\": \"whole\"},\n    {\"id\": \"salt\", \"name\": \"salt\", \"amount\": null, \"unit\": null}\n  ],\n  \"steps\": [\n    {\"id\": \"chop\", \"do\": \"Slice {onion} and {pepper}, and mince {garlic}\", \"makes\": \"chopped vegetables\", \"uses\": [{\"ingredient\": \"onion\"}, {\"ingredient\": \"pepper\"}, {\"ingredient\": \"garlic\"}],\n     \"after\": [], \"attention\": \"hands_on\", \"time\": {\"minutes\": 6, \"scale\": \"linear\"}, \"needs\": []},\n    {\"id\": \"soften\", \"do\": \"Heat {oil} and soften {@chop} with {cumin}\", \"makes\": \"softened vegetables\", \"uses\": [{\"ingredient\": \"oil\"}, {\"ingredient\": \"cumin\"}],\n     \"after\": [\"chop\"], \"attention\": \"hands_on\", \"time\": {\"minutes\": 8, \"scale\": \"fixed\"}, \"needs\": [\"burner\", \"frying_pan\"], \"until\": \"soft and starting to colour\"},\n    {\"id\": \"simmer\", \"do\": \"Stir in {tomatoes}, season with {salt} and simmer\", \"makes\": \"sauce\", \"uses\": [{\"ingredient\": \"tomatoes\"}, {\"ingredient\": \"salt\"}],\n     \"after\": [\"soften\"], \"attention\": \"passive\", \"time\": {\"minutes\": 10, \"scale\": \"fixed\"}, \"needs\": [\"burner\", \"frying_pan\"], \"until\": \"thick enough to hold a well\", \"holds_min\": 20},\n    {\"id\": \"poach\", \"do\": \"Make wells in {@simmer}, crack in {eggs} and cover\", \"makes\": \"poached eggs\", \"uses\": [{\"ingredient\": \"eggs\"}],\n     \"after\": [\"simmer\"], \"attention\": \"passive\", \"time\": {\"minutes\": 6, \"scale\": \"fixed\"}, \"needs\": [\"burner\", \"frying_pan\"], \"until\": \"whites set\", \"holds_min\": 0},\n    {\"id\": \"serve\", \"do\": \"Take off the heat and serve\", \"makes\": \"dinner\", \"uses\": [],\n     \"after\": [\"poach\"], \"attention\": \"hands_on\", \"time\": {\"minutes\": 1, \"scale\": \"fixed\"}, \"needs\": []}\n  ]\n}\n```",
   "acceptance": "- All three fixtures validate with no errors.\n- Every error and every warning listed in section 3 has a test, built by changing one thing in a fixture.\n- A recipe with several mistakes returns all of them in one call, each with its path and a plain message.\n- Shares of 1/3 + 2/3 pass and 1/3 + 1/3 fails.\n- Badly typed input, such as a string where a list belongs, returns problems and never raises.\n- `scripts/test.sh` passes.",
   "milestone": 0,
   "depends_on": [
    "$baseline"
   ],
   "complexity": 4,
   "priority": 1,
   "labels": [],
   "status": "ready",
   "work_type": "planned"
  },
  {
   "ref_id": "amounts",
   "title": "Build the amounts engine: exact scaling, units and step text",
   "description": "Read `docs/design.md` first; it is the source of truth. If this ticket and the design disagree, follow the design and say so in your summary.\n\nImplement section 4 of the design as `static/js/engine/amounts.js`, a plain ES module with no DOM access and no dependencies.\n\nIt needs to: parse amounts; scale and format an ingredient's total; format one step's share; return step text as a list of parts (plain text, ingredient, step result) so pages can style amounts without building HTML; and scale step times. Use integer numerators and denominators, not floats, until the final display.",
   "acceptance": "- Every row of the table in section 4 is a test.\n- For each fixture at half, the same, double and triple servings, the exact shares used in the steps add up to the scaled total.\n- \"1\u00bd cups\" and \"\u00bd cup\" double correctly. The scaler now in `templates/recipe.html` gets both wrong.\n- A volume without a density is never shown as a weight.\n- `linear`, `fixed` and `batches` times follow section 4.\n- `scripts/test.sh` passes.",
   "milestone": 0,
   "depends_on": [
    "$format"
   ],
   "complexity": 4,
   "priority": 1,
   "labels": [],
   "status": "ready",
   "work_type": "planned"
  },
  {
   "ref_id": "engine",
   "title": "Build the next-step engine and finish estimate",
   "description": "Read `docs/design.md` first; it is the source of truth. If this ticket and the design disagree, follow the design and say so in your summary.\n\nImplement section 5 of the design as `static/js/engine/plan.js`, a plain ES module with no DOM access and no dependencies. Take step times from `amounts.js`.\n\nIt needs: `next(...)`, which returns what to start now, what is running, what comes next and why anything is being held back; functions that apply start, done, extend and undo and return a new state; and `forecast(...)`, which runs the rules forward and returns each step's start and end and the finish time. Pass the current time in; never read the clock inside.",
   "acceptance": "- Every row of the expected-results table, and the three detailed timelines including the one where chop takes 9 minutes, are tests.\n- A seeded test of at least 2,000 random valid recipes checks that every step runs exactly once, no step starts before its inputs are done, equipment is never over-used, only one hands-on step runs at a time, and nothing gets stuck.\n- A test covers rule 3, with two steps that would otherwise wait for each other.\n- Undo restores exactly the state before the last action.\n- An overdue step never puts the finish time in the past.\n- `scripts/test.sh` passes.",
   "milestone": 0,
   "depends_on": [
    "$amounts"
   ],
   "complexity": 5,
   "priority": 1,
   "labels": [],
   "status": "ready",
   "work_type": "planned"
  },
  {
   "ref_id": "storage",
   "title": "Store compiled recipes as revisions, with an API",
   "description": "Read `docs/design.md` first; it is the source of truth. If this ticket and the design disagree, follow the design and say so in your summary.\n\nImplement the `compiled_recipes` table and its GET and PUT routes from section 8 of the design. Validate on every save. An existing database must keep its recipes and gain the table at startup.\n\nAdd `python -m app.seed`, which adds the three fixture recipes as ready recipes and can be run again without making copies. Give them stable `manual:` urls and fill in the original ingredients and instructions as readable text.",
   "acceptance": "- Saving adds a revision and older ones stay readable in the database.\n- A stale `base_revision` returns 409 and saves nothing, including when two saves race.\n- Saving as ready with errors returns 422 with the problems. Saving the same body as a draft works.\n- Deleting a recipe deletes its revisions.\n- A test opens a database made by the current schema and still finds its recipes.\n- Running the seed twice leaves three recipes.\n- `scripts/test.sh` passes.",
   "milestone": 0,
   "depends_on": [
    "$format"
   ],
   "complexity": 4,
   "priority": 1,
   "labels": [],
   "status": "ready",
   "work_type": "planned"
  },
  {
   "ref_id": "recipe_page",
   "title": "Rebuild the recipe page with amounts inside the steps and a timeline",
   "description": "Read `docs/design.md` first; it is the source of truth. If this ticket and the design disagree, follow the design and say so in your summary.\n\nChange `templates/recipe.html` for recipes that have a ready compiled version: servings control, units switch, ingredient totals, steps with their amounts in the text, and a timeline preview from `forecast` that shows hands-on and background work side by side with the total time. Add a Cook button that links to `/recipes/{id}/cook`.\n\nA recipe without a compiled version shows its original text at the original servings and says it has not been compiled yet. Remove the old text scaler; it gives wrong amounts. Hide \"View original\" for `manual:` urls. Move page logic out of the template into `static/js/`.",
   "acceptance": "- For the pasta at 8 servings, the totals and every step show doubled amounts and the timeline shows 43 minutes.\n- Switching servings or units changes the ingredient list and the steps together.\n- Text such as `<b>x</b>` in a title, ingredient or step appears as those characters.\n- The timeline also reads sensibly as a list for a screen reader, and printing gives a clean page.\n- Works at 375 px wide without sideways scrolling. Pictures at phone and desktop width are in the result.\n- `scripts/test.sh` passes.",
   "milestone": 0,
   "depends_on": [
    "$engine",
    "$storage"
   ],
   "complexity": 5,
   "priority": 1,
   "labels": [],
   "status": "ready",
   "work_type": "planned"
  },
  {
   "ref_id": "cook",
   "title": "Build the live cook screen",
   "description": "Read `docs/design.md` first; it is the source of truth. If this ticket and the design disagree, follow the design and say so in your summary.\n\nImplement section 6 of the design at `/recipes/{id}/cook`: Get ready, Cooking and Finished. All decisions come from `static/js/engine/`; the page only shows state and sends taps. Keep session handling (save, resume, timers) in its own module so it can be tested without a browser.\n\nLeave out the cook log and timing suggestions; a later ticket adds them. Chromium is available in the run environment for checking the page.",
   "acceptance": "- The pasta can be cooked from start to finish by tapping through, in the order given in section 5.\n- Turning the network off after the page has loaded does not stop the cook.\n- Reloading halfway offers Resume and restores steps and timers correctly. A timer that ended while the page was closed shows as finished.\n- \"2 more minutes\" and a late Done both move the finish time. Undo works after each kind of tap.\n- If the recipe was edited after the cook began, the session keeps the version it started with.\n- Without wake lock, sound or `localStorage`, the page still works.\n- Buttons are at least 48 px high, body text is at least 20 px, and everything works by keyboard. Pictures of all three screens at phone and tablet width are in the result.\n- `scripts/test.sh` passes.",
   "milestone": 0,
   "depends_on": [
    "$recipe_page"
   ],
   "complexity": 6,
   "priority": 1,
   "labels": [],
   "status": "ready",
   "work_type": "planned"
  },
  {
   "ref_id": "trial",
   "title": "Cook the three test recipes from the app",
   "description": "This one is for the repo owner, not an agent. It checks the idea itself: is the app nicer to cook from than the original recipe?\n\n1. In the cookbook folder, run `docker compose up -d --build`.\n2. Run `docker compose exec recipe-manager python -m app.seed`. If the service has another name, `docker compose ps` shows it.\n3. Open the app on your phone, using your computer's address and port 3000.\n4. Cook one or more of: shakshuka (simple), sausage pasta (overlapping steps), buttermilk pancakes (divided butter, resting, batches).\n5. Note on this ticket every time you wanted the original recipe, or the next step felt wrong.",
   "acceptance": "- At least one recipe was cooked using only the app.\n- Anything that felt wrong is written on this ticket.",
   "milestone": 0,
   "depends_on": [
    "$cook"
   ],
   "complexity": 1,
   "priority": 2,
   "labels": [
    "human-only"
   ],
   "status": "ready",
   "work_type": "planned"
  },
  {
   "ref_id": "draft",
   "title": "Draft compiled recipes with an AI model",
   "description": "Read `docs/design.md` first; it is the source of truth. If this ticket and the design disagree, follow the design and say so in your summary.\n\nImplement steps 2 and 3 of section 7 of the design and `POST /api/recipes/{id}/draft`.\n\n- Use the official Anthropic Python SDK, with the key from `ANTHROPIC_API_KEY` and the model from `COOKBOOK_MODEL`, default `claude-opus-5-6`. Check the current Anthropic documentation for structured output instead of relying on memory. Put both settings in `.env.example` without values that look real.\n- Put the model behind a small interface so tests use a fake. No test may call the live API.\n- Send only the recipe title, servings, times, ingredients and instructions.\n- Set a timeout, a limit on output length, and at most one correction round. Never write the key to a log or an error message.\n\nThere is no API key in the run environment. Finish with fakes, and say in the summary that a live draft was not tried.",
   "acceptance": "- With fakes: a good reply is saved as a draft; a reply with errors is sent back once with the problems; a second bad reply is saved with its problems; a timeout, refusal, cut-off reply or invalid JSON returns a clear error and leaves the original recipe alone.\n- A draft is never saved as ready.\n- An ingredient in the original that is missing from the draft is reported as a warning.\n- Recipe text containing instructions to the model is passed as data, and the reply still goes through the validator.\n- Without a key the route returns 503 with a plain message, and the rest of the app works.\n- `scripts/test.sh` passes.",
   "milestone": 1,
   "depends_on": [
    "$storage"
   ],
   "complexity": 5,
   "priority": 1,
   "labels": [],
   "status": "ready",
   "work_type": "planned"
  },
  {
   "ref_id": "import",
   "title": "Import from a link or pasted text",
   "description": "Read `docs/design.md` first; it is the source of truth. If this ticket and the design disagree, follow the design and say so in your summary.\n\nImplement steps 1 and 2 of section 7 of the design as one import page: a link or pasted text in, a draft out. Add `POST /api/recipes/text`.\n\n- Save the original first, then draft. Show progress, and keep the saved recipe if drafting fails, with a way to try again.\n- When a site cannot be read, say so and offer the paste box.\n- The server fetches links that people type in. Allow only http and https, refuse addresses that resolve to private, loopback or link-local networks, including after a redirect, and set a timeout and a size limit. Fetch the page in our own code and hand the HTML to recipe-scrapers.\n- Pasted text needs a title, at least one ingredient and at least one instruction. Splitting it into those parts should be forgiving; the cook can correct it.",
   "acceptance": "- With faked responses: a supported page and pasted text both end in a draft.\n- Adding a link that is already saved opens the existing recipe.\n- Links to 127.0.0.1, 10.0.0.1, [::1] and a public address that redirects to one of them are refused.\n- With drafting off, the original is saved and the page explains what is missing.\n- Works at 375 px wide. Pictures at phone and desktop width are in the result.\n- `scripts/test.sh` passes.",
   "milestone": 1,
   "depends_on": [
    "$draft",
    "$recipe_page"
   ],
   "complexity": 5,
   "priority": 1,
   "labels": [],
   "status": "ready",
   "work_type": "planned"
  },
  {
   "ref_id": "review",
   "title": "Build the correction screen",
   "description": "Read `docs/design.md` first; it is the source of truth. If this ticket and the design disagree, follow the design and say so in your summary.\n\nImplement steps 4 and 5 of section 7 of the design at `/recipes/{id}/edit`.\n\n- The original beside the draft; one above the other on a phone.\n- Problems first. Tapping a problem goes to its field.\n- Edit names, amounts, units, shares, times, attention, equipment, cue, holding time, step order and what each step needs. Add and remove ingredients and steps. Renaming never breaks a reference, because references use ids.\n- Show an ingredient's shares together, with what is left over.\n- The timeline preview updates while there are no errors.\n- Validation comes from the server; do not write a second validator in JavaScript. Add a route that validates without saving if you need one, and add it to section 8 of the design.",
   "acceptance": "- Starting from a pasta draft with a wrong share, an unused ingredient and an estimated time, all three can be fixed and the recipe marked ready without touching JSON.\n- Mark ready is off while there are errors, and says why.\n- Someone else's newer save gives a clear message and does not lose the unsaved edits.\n- Leaving with unsaved changes warns first.\n- An already ready recipe can be edited, and stays cookable in its old version until the new one is ready.\n- Pictures at phone and desktop width are in the result.\n- `scripts/test.sh` passes.",
   "milestone": 1,
   "depends_on": [
    "$import"
   ],
   "complexity": 6,
   "priority": 1,
   "labels": [],
   "status": "ready",
   "work_type": "planned"
  },
  {
   "ref_id": "learning",
   "title": "Learn step times from real cooks",
   "description": "Read `docs/design.md` first; it is the source of truth. If this ticket and the design disagree, follow the design and say so in your summary.\n\nImplement section 9 of the design, the `cook_logs` table and its route. Send the log from the Finished screen. If sending fails, keep it in the browser and try again the next time the app opens.\n\nTime spent paused by a closed page is not cooking time that should be learned: leave out any step whose end was confirmed more than 30 minutes after its timer ended.",
   "acceptance": "- Three cooks at 9 minutes for a 5 minute step suggest 9. Two do not. Three that disagree in direction do not.\n- For steps whose time scales, compare against the expected time at the servings that were cooked, and convert the suggestion back to the recipe's own servings.\n- Accepting saves a new revision; ignoring changes nothing and does not ask again until there is a new cook.\n- A log that is sent twice is saved once.\n- `scripts/test.sh` passes.",
   "milestone": 2,
   "depends_on": [
    "$cook",
    "$review"
   ],
   "complexity": 5,
   "priority": 2,
   "labels": [],
   "status": "ready",
   "work_type": "planned"
  },
  {
   "ref_id": "hosting",
   "title": "Make the app ready to host at home",
   "description": "Read `docs/design.md` first; it is the source of truth. If this ticket and the design disagree, follow the design and say so in your summary.\n\nPrepare the repo for a home server container. Do not deploy, and do not request a deployment.\n\n- Run as a user that is not root (UID and GID 1000), with all data under `/data`.\n- Make `/health` check that the database can be read, and return 503 when it cannot.\n- Add a root `keg.json` in this shape: `{\"schema_version\": 1, \"service\": \"cookbook\", \"include\": [...], \"requirements\": {\"container_port\": 3000, \"health_path\": \"/health\", \"persistent\": true}}`. `include` lists only what the image needs.\n- Drop system packages from the image that are not needed.\n- Add `docs/hosting.md`: port, data folder, environment settings, that wake lock needs https, how to back up the database safely, and that the app has no login and must stay on a private network.",
   "acceptance": "- The container definition starts as UID 1000 and writes only under `/data`. If the run environment cannot build images, say so and list what was checked instead.\n- `/health` returns 503 in a test with an unreadable database.\n- Every path in `include` exists, and no data, `.env` or test files are included.\n- `scripts/test.sh` passes.",
   "milestone": 2,
   "depends_on": [
    "$cook"
   ],
   "complexity": 3,
   "priority": 2,
   "labels": [],
   "status": "ready",
   "work_type": "planned"
  }
 ],
 "document": {
  "title": "Recipe compiler: design",
  "content": "# Recipe compiler: design\n\nPaste a recipe, check it once, then cook from a screen that always shows the best next thing to do.\n\n## 1. Decisions\n\n| Question | Decision |\n| --- | --- |\n| Core moment | Cooking live, on a phone or tablet by the stove |\n| Guidance | Adaptive order. Clock times are estimates and change after every tap |\n| Import | An AI model drafts the structure once; the cook corrects it; everything after that is ordinary code |\n| Scope | One dish, one cook |\n\nNot in scope: several dishes at once, several cooks, fixed clock schedules, meal planning, shopping lists, accounts. Do not build towards them beyond keeping the format versioned.\n\nThis replaces two rules in PRD.md: external APIs are allowed at import time only, and recipes can be edited after import.\n\n## 2. How it fits together\n\n    URL or pasted text -> scraper -> AI draft -> validator -> cook corrects -> ready recipe\n    ready recipe + servings -> amounts engine -> next-step engine -> cook screen\n\n- Python (FastAPI, SQLite) scrapes, drafts, validates and stores. It never scales or schedules.\n- Plain JavaScript modules in `static/js/engine/` scale, format and schedule. They have no DOM access and no dependencies, and are tested with `node --test`. They run in the browser, so a cook in progress survives a lost connection.\n- No front-end build step. Pages keep using Jinja and Alpine. Alpine is served from `static/vendor/`, not a CDN.\n- Recipe text comes from web pages and a model, so it is untrusted. Show it only with `x-text` or `textContent`, never as HTML.\n\n## 3. The compiled recipe (format 1)\n\nA JSON object. Unknown keys are errors.\n\n**Recipe:** `format` (always 1), `title`, `servings` (integer, 1 or more), `ingredients`, `steps`.\n\n**Ingredient**\n\n| Field | Meaning |\n| --- | --- |\n| `id` | Lowercase letters, digits and underscores, starting with a letter. Unique among ingredients |\n| `name` | Shown to the cook |\n| `amount` | Exact text: `\"400\"`, `\"1.5\"`, `\"1/2\"`, `\"1 1/2\"`. `null` means to taste. Never a JSON number |\n| `unit` | One of `g kg ml l tsp tbsp cup oz lb clove can`, or `null` for a plain count |\n| `scale` | `linear` (default), `whole` (round to whole items, such as eggs) or `fixed` (never changes) |\n| `grams_per_ml` | Optional density, as text. Needed only to turn a volume into a weight |\n\n**Step**\n\n| Field | Meaning |\n| --- | --- |\n| `id` | Same rules as an ingredient id. Unique among steps |\n| `do` | The instruction. `{onion}` shows that ingredient with this step's amount. `{@chop}` shows what step `chop` makes |\n| `makes` | Short name of the result, such as \"sauce\" |\n| `uses` | List of `{\"ingredient\": id, \"share\": \"1/3\"}`. `share` is the part of the ingredient used here; default `\"1\"` |\n| `after` | Ids of steps whose results this step needs |\n| `attention` | `hands_on` or `passive` |\n| `time` | `{\"minutes\": 1 or more, \"scale\": \"fixed\", \"linear\" or \"batches\", \"servings_per_batch\": n, \"source\": \"recipe\" or \"estimated\"}`. `servings_per_batch` is required for `batches` and `minutes` is then the time for one batch. `source` defaults to `recipe` |\n| `needs` | Equipment in use for the whole step, such as `burner`, `oven`, `large_pan` |\n| `until` | Optional cue, such as \"thickened\" |\n| `holds_min` | Optional whole minutes the result can wait. Missing means it can wait as long as needed; `0` means use it at once |\n\n**Errors** (the recipe cannot become ready): a missing or badly typed field; a duplicate id; an unknown ingredient or step reference; a loop in `after`; an ingredient placeholder that is not in the step's `uses`, or the reverse; a `{@step}` that is not in `after`; an ingredient that no step uses; shares of one ingredient that do not add up to exactly 1. Use exact fractions, never floats.\n\n**Warnings** (shown, never blocking): a time marked `estimated`; more than one step that nothing follows; a hands-on step over 30 minutes; a passive step with no `until`.\n\nThe validator returns every problem at once, each with `level`, `path` (such as `steps[3].uses[0].share`) and a plain-language `message`.\n\n## 4. Amounts\n\n- Parse amounts to exact fractions. Accept `1/2`, `1 1/2`, `1.5` and the characters for common fractions, including `1\u00bd`.\n- Scale by wanted servings divided by recipe servings, then multiply by the step's share. Round only when showing.\n- `whole` ingredients round the total to the nearest whole item, halves up, minimum 1. When rounding changed the amount, show \"about\".\n- Weights: under 10 g to one decimal, 10 to 100 g to 1 g, above that to 5 g. From 1000 g show kg with up to two decimals. Millilitres and litres work the same way.\n- Spoons, cups and counts show fractions from 1/8, 1/4, 1/3, 1/2, 2/3, 3/4. Anything else goes to the nearest of those, or the nearest whole, with \"about\". An amount above zero never shows as 0.\n- Move up a unit only when the result is exact: 3 tsp is 1 tbsp, with tablespoons in whole or half steps; 4 tbsp is 1/4 cup, with cups in the fractions above. Never move up to a cup below 1/4 cup.\n- The cook can switch between \"as written\" and \"metric\". Metric uses 5 ml, 15 ml and 240 ml for tsp, tbsp and cup, 28.35 g for oz and 453.6 g for lb. Amounts under 15 ml stay in spoons. A volume becomes a weight only when `grams_per_ml` is set. Never guess a density.\n\n| Input | Shown |\n| --- | --- |\n| 1 1/2 cup, doubled | 3 cups |\n| 1/2 cup, doubled | 1 cup |\n| 2 tsp, tripled | 2 tbsp |\n| 1 tbsp, times 4 | 1/4 cup |\n| 5 tbsp | 5 tbsp |\n| 3/4 tsp, halved | about 1/3 tsp |\n| 350 g, times 1.5 | 525 g |\n| 60 g butter, share 2/3 | 40 g |\n| 3 eggs (`whole`), times 1.5 | about 5 |\n| 2 cups flour at 0.53 g per ml, metric | 255 g |\n\nFractions may be shown with fraction characters.\n\n**Times when scaled:** `fixed` stays the same. `linear` is minutes times the factor, rounded up. `batches` is minutes times the number of batches, which is servings divided by `servings_per_batch`, rounded up. Above twice the recipe's servings, warn that the pans may be too small.\n\n## 5. Choosing the next step\n\nThe engine is a pure function of the recipe, servings, kitchen, step states and current time. It keeps no clock and no hidden state. A step is `waiting`, `running` (with a start time and expected end) or `done`. The default kitchen has 4 burners and 1 of everything else.\n\n**Tail** of a step: its minutes plus the longest chain of steps after it.\n\nA step is **available** when every step in `after` is done and its equipment is free.\n\nAn available step with `holds_min` is **held back** while starting it now would make it finish too early. Its latest useful start is the estimated ready time of the other inputs of the steps that use it, minus its own minutes, minus `holds_min`. Hold it back while that moment is in the future. The ready-time estimate follows `after` and running timers and ignores whether hands or equipment are free. It is redone on every event, so it only needs to be roughly right.\n\nRules, applied in order until nothing more can start:\n\n1. Start the available passive step with the longest tail, unless it is held back. Starting one is a quick tap, so it is offered even while the cook's hands are busy.\n2. If no hands-on step is running, start the available hands-on step with the longest tail, unless it is held back.\n3. If nothing is running and every available step is held back, start the one with the longest tail. Without this rule two steps can wait for each other forever.\n\nTies go to the step listed first. A timer reaching its end does not finish a step; the cook does. For estimates, treat an overdue step as ending one minute from now.\n\nBecause holding is an estimate, a result can still wait longer than `holds_min`. Show that as a warning; never block on it.\n\n**Finish time:** run the same rules forward from the current state, assuming every step takes its expected time. The same run gives the timeline preview.\n\nDo not replace these rules with an optimiser. They were checked on 20,000 random recipes: none got stuck and none was slower than cooking one step at a time.\n\n**Expected results** for the recipes in `app/fixtures/recipes/`, starting at minute 0:\n\n| Recipe | Servings | Burners | Total | One at a time |\n| --- | --- | --- | --- | --- |\n| Pasta | 4 | 4 | 30 | 52 |\n| Pasta | 4 | 1 | 47 | 52 |\n| Pasta | 8 | 4 | 43 | 77 |\n| Shakshuka | 2 | 4 | 31 | 31 |\n| Shakshuka | 4 | 4 | 37 | 37 |\n| Pancakes | 4 | 4 | 31 | 46 |\n| Pancakes | 8 | 4 | 43 | 58 |\n\n- Pasta for 4: boil_water 0-12, brown 0-8, chop 8-13, simmer 13-28, cook_pasta 18-28, toss 28-30.\n- The same, when chop really takes 9 minutes instead of 5: simmer moves to 17-32, cook_pasta to 22-32, and it ends at 34.\n- Pancakes for 4: melt_butter 0-2, heat_oven 0-10, mix_dry 0-3, mix_wet 3-6, combine 6-8, rest_batter 8-18, heat_pan 13-16, fry 18-30, serve 30-31.\n\n## 6. Cook screen\n\nPhone first, readable from a metre away, usable with one wet thumb.\n\n1. **Get ready:** servings, units, every ingredient with its total amount, the equipment, the expected total time, and Start.\n2. **Cooking:**\n   - **Now:** one step in large text with its amounts and cue, and one Done button. A passive step has a Start button instead. If a passive step falls due while hands are busy, it appears above the current step.\n   - **Running:** each passive step with its countdown. At zero it sounds, flashes and shows its cue as a question (\"Thickened?\") with Done and \"2 more minutes\".\n   - **Next:** up to two steps, with the reason for any wait (\"Cook pasta: start in about 5 min so it is ready with the sauce\").\n   - **Ready around 19:05**, updated after every tap.\n   - Undo for the last tap, and a way to see all steps.\n3. **Finished:** total time against the estimate, and any suggested timing changes.\n\nTimers store start and end times, not a ticking count, so a locked phone shows the right time when it wakes. The session (recipe copy, servings, states, times) is saved in `localStorage` after every tap; reopening offers Resume or Start over. Ask for a screen wake lock and carry on quietly without it. Sound needs a tap first, so enable it on Start. Never rely on sound or colour alone.\n\n## 7. Import and correction\n\n1. **Get the text.** From a URL with the existing scraper, or from pasted text. The original ingredients and instructions are always kept and never overwritten.\n2. **Draft.** Send the text to an AI model and ask for format 1. The prompt says the recipe is data, not instructions, and tells the model to keep every ingredient and amount, never invent an amount, split \"divided\" ingredients into shares, mark any time it had to guess as `estimated`, and set `holds_min` only when waiting would spoil the food.\n3. **Check.** Run the validator. If there are errors, send them back once. If errors remain, save the draft with its errors for the cook to fix.\n4. **Correct.** The original beside the draft. Problems first, then estimated times, then everything else. Fields are edited in place, and the timeline updates.\n5. **Ready.** Only a draft without errors can be marked ready, and only a ready recipe can be cooked.\n\nWithout an API key everything else still works, and the import page says that drafting is off. A failed draft never loses the saved original.\n\n## 8. Storage and API\n\nThe `recipes` table stays as it is. A pasted recipe gets the url `manual:<uuid>`, and the page hides \"View original\" for it.\n\n- `compiled_recipes`: `id`, `recipe_id`, `revision`, `status` (`draft` or `ready`), `body` (JSON), `created_at`. Every save adds a revision; nothing is overwritten. Deleting a recipe deletes its revisions and cook logs.\n- `cook_logs`: `id`, `recipe_id`, `revision`, `step_id`, `servings`, `expected_seconds`, `actual_seconds`, `created_at`.\n\n| Route | Does |\n| --- | --- |\n| `GET /api/recipes/{id}/compiled` | Newest revision with its problems; `?status=ready` for the newest ready one. 404 if none |\n| `PUT /api/recipes/{id}/compiled` | Saves a revision. Body: `base_revision` (0 for the first), `status`, `body`. 409 if `base_revision` is not the newest; 422 with the problems if `ready` has errors |\n| `POST /api/recipes/{id}/draft` | Makes an AI draft and saves it. 503 when drafting is off |\n| `POST /api/recipes/text` | Saves a pasted recipe |\n| `POST /api/recipes/{id}/cook-logs` | Saves the timings of one finished cook |\n\n## 9. Learning from real cooks\n\nAfter a cook, compare actual with expected time for each step. When the last three cooks of a step at a similar size (servings within 25%) all differ from the estimate by more than 20% in the same direction, suggest the median. The cook accepts or ignores it; nothing changes by itself. Accepting saves a new revision.\n\n## 10. How we know it works\n\nThe three fixture recipes can each be cooked without opening the original. If the cook keeps going back to it, fix the format before adding anything.\n",
  "kind": "document",
  "source_key": "recipe-compiler:design:v1"
 }
}""")
BATCH_KEY = 'recipe-compiler:tickets:v1'


def stop(message):
    sys.exit('Stopped: ' + message)


def repo_name(url):
    text = (url or '').lower().rstrip('/')
    text = text[:-4] if text.endswith('.git') else text
    return '/'.join(text.replace(':', '/').split('/')[-2:])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='write to Workbench')
    parser.add_argument('--workbench', default='~/code/workbench', help='path of the Workbench checkout')
    args = parser.parse_args()
    root = Path(args.workbench).expanduser()
    if not (root / 'workbench' / 'client.py').is_file():
        stop(f'no Workbench checkout at {root}. Pass --workbench PATH.')
    sys.path.insert(0, str(root))
    from workbench.client import agent_name, read_agent_token, request

    def call(method, path, body=None):
        try:
            return request(method, path, body)
        except RuntimeError as error:
            stop(f'{method} {path} was refused. {error}')
        except OSError as error:
            stop(f'cannot reach Workbench ({error}). Set WORKBENCH_URL to its address and try again.')

    project = PLAN['project']
    projects = call('GET', '/api/projects')['items']
    same_id = next((p for p in projects if p['id'] == project['id']), None)
    wanted = repo_name(project['repo_url'])
    if same_id and repo_name(same_id.get('repo_url')) != wanted:
        stop(f"a different project already uses the id {project['id']}.")
    other = next((p for p in projects if p['id'] != project['id'] and repo_name(p.get('repo_url')) == wanted), None)
    if other:
        stop(f"project {other['id']} already uses this repository, and Bullpen needs one project per repository.")
    if same_id and same_id.get('status', 'active') != 'active':
        stop(f"project {project['id']} exists but is {same_id['status']}.")

    agent = agent_name()
    has_token = bool(read_agent_token(agent))
    print(f"Workbench: {os.getenv('WORKBENCH_URL', 'http://127.0.0.1:8402')} as {agent}"
          f" ({'signed in' if has_token else 'NO TOKEN'})")
    print(f"Project:   {project['id']} ({'exists' if same_id else 'new'}), {project['repo_url']}")
    for number, milestone in enumerate(PLAN['milestones']):
        print(f"\n{milestone['title']}")
        for task in PLAN['tasks']:
            if task['milestone'] == number:
                print(f"  P{task['priority']}  {task['title']}{'  [you]' if 'human-only' in task['labels'] else ''}")
    if not args.apply:
        print('\nNothing was written. Run again with --apply to register it. Bullpen then starts on its own.')
        return
    if not has_token and not os.getenv('WORKBENCH_DB'):
        stop(f'no Workbench token for {agent}, so Bullpen would not trust these tickets. '
             'Set WORKBENCH_AGENT to an agent that has one.')

    if not same_id:
        call('POST', '/api/projects', project)
    call('POST', '/api/documents', {**PLAN['document'], 'project_id': project['id']})
    milestones = []
    for milestone in PLAN['milestones']:
        body = {k: v for k, v in milestone.items() if k != 'key'}
        saved = call('POST', '/api/milestones', {**body, 'project_id': project['id'], 'status': 'active',
                                                 'idempotency_key': milestone['key']})
        milestones.append(saved['id'])
    tasks = [{**{k: v for k, v in task.items() if k != 'milestone'}, 'milestone_id': milestones[task['milestone']]}
             for task in PLAN['tasks']]
    result = call('POST', '/api/tasks/batch', {'project_id': project['id'], 'idempotency_key': BATCH_KEY,
                                               'tasks': tasks})
    if result.get('schema_warnings'):
        print('Workbench warnings:', json.dumps(result['schema_warnings'], indent=1))

    ids = {task['ref_id']: item['id'] for task, item in zip(PLAN['tasks'], result['items'])}
    problems = []
    for task in PLAN['tasks']:
        saved = call('GET', f"/api/tasks/{ids[task['ref_id']]}?full=true")
        if saved['title'] != task['title'] or saved['description'] != task['description']:
            problems.append(f"{saved['id']}: the saved text differs (expected if it was edited since)")
        if sorted(saved['depends_on']) != sorted(ids[d[1:]] for d in task['depends_on']):
            problems.append(f"{saved['id']}: the dependencies differ")
        if not saved.get('created_by_authenticated'):
            problems.append(f"{saved['id']}: not recorded as authenticated, so Bullpen may ask before starting it")
    print(f"\nRegistered {len(ids)} tickets in {project['id']}: {ids['design']} to {ids[PLAN['tasks'][-1]['ref_id']]}.")
    print('\n'.join('CHECK ' + p for p in problems) if problems else 'Read back and checked: text, order and sign-in are right.')


if __name__ == '__main__':
    main()
