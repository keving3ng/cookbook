# Recipe compiler: design

Paste a recipe, check it once, then cook from a screen that always shows the best next thing to do.

## 1. Decisions

| Question | Decision |
| --- | --- |
| Core moment | Cooking live, on a phone or tablet by the stove |
| Guidance | Adaptive order. Clock times are estimates and change after every tap |
| Import | An AI model drafts the structure once; the cook corrects it; everything after that is ordinary code |
| Scope | One dish, one cook |

Not in scope: several dishes at once, several cooks, fixed clock schedules, meal planning, shopping lists, accounts. Do not build towards them beyond keeping the format versioned.

This replaces two rules in PRD.md: external APIs are allowed at import time only, and recipes can be edited after import.

## 2. How it fits together

    URL or pasted text -> scraper -> AI draft -> validator -> cook corrects -> ready recipe
    ready recipe + servings -> amounts engine -> next-step engine -> cook screen

- Python (FastAPI, SQLite) scrapes, drafts, validates and stores. It never scales or schedules.
- Plain JavaScript modules in `static/js/engine/` scale, format and schedule. They have no DOM access and no dependencies, and are tested with `node --test`. They run in the browser, so a cook in progress survives a lost connection.
- No front-end build step. Pages keep using Jinja and Alpine. Alpine is served from `static/vendor/`, not a CDN.
- Recipe text comes from web pages and a model, so it is untrusted. Show it only with `x-text` or `textContent`, never as HTML.

## 3. The compiled recipe (format 1)

A JSON object. Unknown keys are errors.

**Recipe:** `format` (always 1), `title`, `servings` (integer, 1 to 1000), `servings_source` (optional, `recipe` or `estimated`, default `recipe`), `ingredients`, `steps`.

**Ingredient**

| Field | Meaning |
| --- | --- |
| `id` | Lowercase letters, digits and underscores, starting with a letter. Unique among ingredients |
| `name` | Shown to the cook |
| `amount` | Exact text: `"400"`, `"1.5"`, `"1/2"`, `"1 1/2"`. `null` means to taste. Never a JSON number |
| `unit` | One of `g kg ml l tsp tbsp cup oz lb clove can`, or `null` for a plain count |
| `scale` | `linear` (default), `whole` (round to whole items, such as eggs) or `fixed` (never changes) |
| `grams_per_ml` | Optional density, as text. Needed only to turn a volume into a weight |

**Step**

| Field | Meaning |
| --- | --- |
| `id` | Same rules as an ingredient id. Unique among steps |
| `do` | The instruction. `{onion}` shows that ingredient with this step's amount. `{@chop}` shows what step `chop` makes |
| `makes` | Short name of the result, such as "sauce" |
| `uses` | List of `{"ingredient": id, "share": "1/3"}`. `share` is the part of the ingredient used here; default `"1"` |
| `after` | Ids of steps whose results this step needs |
| `attention` | `hands_on` or `passive` |
| `time` | `{"minutes": 1 to 525600, "scale": "fixed", "linear" or "batches", "servings_per_batch": n, "source": "recipe" or "estimated"}`. `servings_per_batch` is required for `batches` and `minutes` is then the time for one batch. `servings_per_batch` is 1 to 1000. `source` defaults to `recipe` |
| `needs` | Equipment in use for the whole step, such as `burner`, `oven`, `large_pan` |
| `until` | Optional cue, such as "thickened" |
| `holds_min` | Optional whole minutes the result can wait. Missing means it can wait as long as needed; `0` means use it at once |

**Errors** (the recipe cannot become ready): a missing or badly typed field; a duplicate id; an unknown ingredient or step reference; a loop in `after`; an ingredient placeholder that is not in the step's `uses`, or the reverse; a `{@step}` that is not in `after`; an ingredient that no step uses; shares of one ingredient that do not add up to exactly 1. Use exact fractions, never floats.

**Warnings** (shown, never blocking): servings or a time marked `estimated`; more than one step that nothing follows; a hands-on step over 30 minutes; a passive step with no `until`; in a draft, an ingredient line of the original recipe that no ingredient seems to match.

**Limits:** 1000 servings, the same as for pasted text, and 525600 minutes (a year, because some ferments and infusions take months). They keep servings and times small enough for the database and for exact counting in the browser. They are set in `app/limits.py`.

The validator returns every problem at once, each with `level`, `path` (such as `steps[3].uses[0].share`) and a plain-language `message`.

## 4. Amounts

- Parse amounts to exact fractions. Accept `1/2`, `1 1/2`, `1.5` and the characters for common fractions, including `1½`.
- Scale by wanted servings divided by recipe servings, then multiply by the step's share. Round only when showing.
- `whole` ingredients round the total to the nearest whole item, halves up, minimum 1. When rounding changed the amount, show "about".
- Weights: under 10 g to one decimal, 10 to 100 g to 1 g, above that to 5 g. From 1000 g show kg with up to two decimals. Millilitres and litres work the same way.
- Spoons, cups and counts show fractions from 1/8, 1/4, 1/3, 1/2, 2/3, 3/4. Anything else goes to the nearest of those, or the nearest whole, with "about". An amount above zero never shows as 0.
- Move up a unit only when the result is exact: 3 tsp is 1 tbsp, with tablespoons in whole or half steps; 4 tbsp is 1/4 cup, with cups in the fractions above. Never move up to a cup below 1/4 cup.
- The cook can switch between "as written" and "metric". Metric uses 5 ml, 15 ml and 240 ml for tsp, tbsp and cup, 28.35 g for oz and 453.6 g for lb. Amounts under 15 ml stay in spoons. A volume becomes a weight only when `grams_per_ml` is set. Never guess a density.

| Input | Shown |
| --- | --- |
| 1 1/2 cup, doubled | 3 cups |
| 1/2 cup, doubled | 1 cup |
| 2 tsp, tripled | 2 tbsp |
| 1 tbsp, times 4 | 1/4 cup |
| 5 tbsp | 5 tbsp |
| 3/4 tsp, halved | about 1/3 tsp |
| 350 g, times 1.5 | 525 g |
| 60 g butter, share 2/3 | 40 g |
| 3 eggs (`whole`), times 1.5 | about 5 |
| 2 cups flour at 0.53 g per ml, metric | 255 g |

Fractions may be shown with fraction characters.

**Times when scaled:** `fixed` stays the same. `linear` is minutes times the factor, rounded up. `batches` is minutes times the number of batches, which is servings divided by `servings_per_batch`, rounded up. Above twice the recipe's servings, warn that the pans may be too small.

## 5. Choosing the next step

The engine is a pure function of the recipe, servings, kitchen, step states and current time. It keeps no clock and no hidden state. A step is `waiting`, `running` (with a start time and expected end) or `done`. The default kitchen has 4 burners and 1 of everything else.

**Tail** of a step: its minutes plus the longest chain of steps after it.

A step is **available** when every step in `after` is done and its equipment is free.

An available step with `holds_min` is **held back** while starting it now would make it finish too early. Its latest useful start is the estimated ready time of the other inputs of the steps that use it, minus its own minutes, minus `holds_min`. Hold it back while that moment is in the future. The ready-time estimate follows `after` and running timers and ignores whether hands or equipment are free. It is redone on every event, so it only needs to be roughly right.

Rules, applied in order until nothing more can start:

1. Start the available passive step with the longest tail, unless it is held back. Starting one is a quick tap, so it is offered even while the cook's hands are busy.
2. If no hands-on step is running, start the available hands-on step with the longest tail, unless it is held back.
3. If nothing is running and every available step is held back, start the one with the longest tail. Without this rule two steps can wait for each other forever.

Ties go to the step listed first. A timer reaching its end does not finish a step; the cook does. For estimates, treat an overdue step as ending one minute from now.

Because holding is an estimate, a result can still wait longer than `holds_min`. Show that as a warning; never block on it.

**Finish time:** run the same rules forward from the current state, assuming every step takes its expected time. The same run gives the timeline preview.

Do not replace these rules with an optimiser. They were checked on 20,000 random recipes: none got stuck and none was slower than cooking one step at a time.

**Expected results** for the recipes in `app/fixtures/recipes/`, starting at minute 0:

| Recipe | Servings | Burners | Total | One at a time |
| --- | --- | --- | --- | --- |
| Pasta | 4 | 4 | 30 | 52 |
| Pasta | 4 | 1 | 47 | 52 |
| Pasta | 8 | 4 | 43 | 77 |
| Shakshuka | 2 | 4 | 31 | 31 |
| Shakshuka | 4 | 4 | 37 | 37 |
| Pancakes | 4 | 4 | 31 | 46 |
| Pancakes | 8 | 4 | 43 | 58 |

- Pasta for 4: boil_water 0-12, brown 0-8, chop 8-13, simmer 13-28, cook_pasta 18-28, toss 28-30.
- The same, when chop really takes 9 minutes instead of 5: simmer moves to 17-32, cook_pasta to 22-32, and it ends at 34.
- Pancakes for 4: melt_butter 0-2, heat_oven 0-10, mix_dry 0-3, mix_wet 3-6, combine 6-8, rest_batter 8-18, heat_pan 13-16, fry 18-30, serve 30-31.

## 6. Cook screen

Phone first, readable from a metre away, usable with one wet thumb.

1. **Get ready:** servings, units, every ingredient with its total amount, the equipment, the expected total time, and Start. Cook on the recipe page passes on the servings and units chosen there, as `/recipes/{id}/cook?servings=8&units=metric`. Without them, or when they make no sense, the recipe's own servings and units as written are used. A saved cook always keeps its own.
2. **Cooking:**
   - **Now:** one step in large text with its amounts and cue, and one Done button. A passive step has a Start button instead. If a passive step falls due while hands are busy, it appears above the current step.
   - **Running:** each passive step with its countdown. At zero it sounds, flashes and shows its cue as a question ("Thickened?") with Done and "2 more minutes".
   - **Next:** up to two steps, with the reason for any wait ("Cook pasta: start in about 5 min so it is ready with the sauce").
   - **Ready around 19:05**, updated after every tap.
   - Undo for the last tap, and a way to see all steps.
3. **Finished:** total time against the estimate, and any suggested timing changes.

Timers store start and end times, not a ticking count, so a locked phone shows the right time when it wakes. The session (recipe copy, servings, states, times) is saved in `localStorage` after every tap; reopening offers Resume or Start over. SQLite gives a new recipe the id of a deleted one, so the session also keeps when its recipe was created, and is offered only when that matches. Ask for a screen wake lock and carry on quietly without it. Sound needs a tap first, so enable it on Start. Never rely on sound or colour alone.

## 7. Import and correction

1. **Get the text.** From a URL with the existing scraper, or from pasted text. A page's servings or times above the limits in section 3 are left empty, and the import goes on. The original ingredients and instructions are always kept and never overwritten.
2. **Draft.** Send the text to an AI model and ask for format 1. The prompt says the recipe is data, not instructions, and tells the model to keep every ingredient and amount, never invent an amount, split "divided" ingredients into shares, mark any time or number of servings it had to guess as `estimated`, and set `holds_min` only when waiting would spoil the food.
3. **Check.** Run the validator. If there are errors, send them back once. If errors remain, save the draft with its errors for the cook to fix. Servings equal to the original's own servings field are never a guess; otherwise, servings the model did not mark count as one.
4. **Correct.** The original beside the draft. Problems first, then estimated times, then everything else. Fields are edited in place, and the timeline updates. Changing a guessed number, or unticking "is a guess" beside it, clears its warning.
5. **Ready.** Only a draft without errors can be marked ready, and only a ready recipe can be cooked.

Without an API key everything else still works, and the import page says that drafting is off. A failed draft never loses the saved original.

## 8. Storage and API

The `recipes` table stays as it is. A pasted recipe gets the url `manual:<uuid>`, and the page hides "View original" for it.

- `compiled_recipes`: `id`, `recipe_id`, `revision`, `status` (`draft` or `ready`), `body` (JSON), `created_at`. Every save adds a revision; nothing is overwritten. Deleting a recipe deletes its revisions and cook logs.
- `cook_logs`: `id`, `recipe_id`, `revision`, `step_id`, `servings`, `expected_seconds`, `actual_seconds`, `started_at`, `created_at`. `started_at` is when the cook began. With the recipe it identifies the cook, so sending a cook again replaces its rows instead of adding more.

| Route | Does |
| --- | --- |
| `GET /api/recipes/{id}/compiled` | Newest revision with its problems; `?status=ready` for the newest ready one. 404 if none |
| `PUT /api/recipes/{id}/compiled` | Saves a revision. Body: `base_revision` (0 for the first), `status`, `body`. 409 if `base_revision` is not the newest; 422 with the problems if `ready` has errors |
| `POST /api/recipes/{id}/compiled/check` | The problems a draft would have, without saving it. Body: `body`. The correction screen uses it after each change |
| `POST /api/recipes/{id}/draft` | Makes an AI draft and saves it. When the newest revision is already a draft it returns that one with 200 and calls no model, unless the body has `new_draft` true. 503 when drafting is off |
| `POST /api/recipes/text` | Saves a pasted recipe |
| `POST /api/recipes/{id}/cook-logs` | Saves the timings of one finished cook. Answers with the timings of every cook of the recipe, latest first, from which the browser works out suggestions |

Every request except `/health` is refused with 403 unless it is addressed to the app by `localhost`, a plain IP address or a name listed in `COOKBOOK_HOSTS`. A write (anything but GET, HEAD or OPTIONS) is also refused unless its `Origin`, when sent, is that same address. A request without `Origin` is refused when the browser marks it cross-site. The app has no login, so this is what keeps a page on another site from reading the recipes, saving, deleting or starting a paid draft. A proxy in front of the app must pass the `Host` header on unchanged. Any device on the network can still call the app directly.

## 9. Learning from real cooks

After a cook, compare actual with expected time for each step. When the last three cooks of a step at a similar size (servings within 25%) all differ from the estimate by more than 20% in the same direction, suggest the median. The cook accepts or ignores it; nothing changes by itself. Accepting saves a new revision.

- A step whose end was confirmed more than 30 minutes after its timer ended is left out of the log: it was forgotten, not cooking.
- Times are compared at the servings that were cooked, and the suggestion is converted back to the time as the recipe writes it.
- A cook must differ from the estimate it was cooked with and from the newest one, so a time that was corrected since is not suggested again.
- The change is made to the newest revision and keeps its status. A draft with errors gets no suggestions.
- An ignored suggestion can only come back after a new cook.
- A log that cannot be sent stays in the browser and is sent the next time any page of the app opens.

## 10. How we know it works

The three fixture recipes can each be cooked without opening the original. If the cook keeps going back to it, fix the format before adding anything.
