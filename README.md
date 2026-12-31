# Recipe Manager

A self-hosted web application for ingesting recipes from URLs and displaying them in a clean, searchable interface. Single Docker container deployment for home server environments.

## Features

- **Recipe Ingestion**: Add recipes from a link (supports major recipe sites) or from pasted text
- **Smart Parsing**: Uses JSON-LD schema.org/Recipe with HTML scraping fallback
- **Clean Interface**: Grid/card view with search functionality
- **Recipe Details**: Full recipe view with servings adjustment
- **Self-Hosted**: Single Docker container, no external services needed (AI drafts are optional)
- **Persistent Storage**: SQLite database with volume mounting

## Quick Start

### Using Docker Compose (Recommended)

1. Clone the repository:
```bash
git clone <repository-url>
cd cookbook
```

2. Start the application:
```bash
docker-compose up -d
```

3. Access the application at `http://localhost:3000`

### Using Docker

```bash
# Build the image
docker build -t recipe-manager .

# Run the container
docker run -d \
  -p 3000:3000 \
  -v ./data:/data \
  --name recipe-manager \
  recipe-manager
```

### Local Development

1. Create a virtual environment:
```bash
python -m venv venv
source venv/bin/activate  # On Windows: venv\Scripts\activate
```

2. Install dependencies:
```bash
pip install -r requirements.txt
```

3. Create a `.env` file (optional):
```bash
cp .env.example .env
```

4. Run the application:
```bash
python -m uvicorn app.main:app --reload --host 0.0.0.0 --port 3000
```

5. Access the application at `http://localhost:3000`

### Example Recipes

To add three example recipes that are ready to cook:

```bash
python -m app.seed
```

In Docker, use `docker exec recipe-manager python -m app.seed`. You can run it again safely: it skips any example that is already there.

## Usage

### Adding Recipes

1. Click "Add a recipe"
2. Enter a link, or paste the recipe's text and check how it was split into title, ingredients and instructions
3. The original is saved first, and then an AI model drafts the structured recipe. If drafting is off or fails, the recipe stays saved and you can try again later

A link that is already saved opens the existing recipe. When a site cannot be read, paste the text instead.

The server only opens public `http` and `https` addresses. Links that lead to a private or local network are refused, also after a redirect.

**Supported Sites**: Works with most major recipe websites including AllRecipes, Serious Eats, NYT Cooking, Food Network, and many more.

### Viewing Recipes

- Browse all recipes on the home page. It shows the newest 100 first; "Show more recipes" adds the next 100
- Use the search bar to find recipes by title or ingredient
- Click on a recipe card to view full details

### Recipe Details

- Change the servings or units: the ingredient list, the amounts inside each step and the times change together
- See a timeline of hands-on and background work, with the expected total time
- A recipe that has not been compiled yet shows its original text, which is never scaled
- Print-friendly view
- Link to original recipe source

### Cooking

- Choose "Cook" on a recipe page. It starts with the servings and units you chose there. Change them if needed, check the ingredients and equipment, and press Start
- The screen shows the one thing to do now, the running timers, what comes next and when the food should be ready. It all updates after every tap, and Undo takes back the last one
- When a timer ends it sounds and flashes until you answer Done or "2 more minutes"
- The cook is saved in the browser after every tap. After a reload, choose Resume or Start over. It keeps the version of the recipe it started with
- At the end the timings are saved. When the last three cooks at a similar size all took over 20% longer, or all over 20% less, than the recipe says, the Finished screen suggests a new time for that step. Accept it to save a new version of the recipe, or ignore it
- Once the page has loaded it needs no connection. Timings that could not be sent are sent the next time you open the app. Keeping the screen on only works over `https` or on `localhost`, because browsers do not allow it elsewhere

### Correcting Recipes

- Choose "Check the draft" after an import, or "Edit" on a recipe page
- The original is shown beside the draft, with the problems first. Tap a problem to go to its field
- When the original does not say how many servings it makes, the AI's number is marked as a guess. Change it, or untick "This number is a guess" if it is right
- Mark the recipe ready once nothing has to be fixed. Until then the earlier ready version, if there is one, can still be cooked

### Deleting Recipes

- Click the "Delete" button on any recipe card
- Confirm deletion in the popup dialog

## API Documentation

Once the application is running, access the interactive API documentation at:
- Swagger UI: `http://localhost:3000/docs`
- OpenAPI schema: `http://localhost:3000/openapi.json`

### API Endpoints

- `POST /api/recipes` - Add recipe from URL (409 with `recipe_id` when it is already saved)
- `POST /api/recipes/text` - Save a pasted recipe: `title`, `ingredients`, `instructions`, and optionally `servings` and `description`
- `GET /api/recipes` - List recipes, newest first (with search/filter). `limit` is 100 unless given, at most 500; `skip` leaves out the first ones; `total` counts all matches
- `GET /api/recipes/{id}` - Get single recipe
- `DELETE /api/recipes/{id}` - Delete recipe
- `GET /api/recipes/{id}/compiled` - Get the newest compiled revision and its problems (`?status=ready` for the newest ready one)
- `PUT /api/recipes/{id}/compiled` - Save a compiled revision
- `POST /api/recipes/{id}/compiled/check` - List the problems a draft would have, without saving it
- `POST /api/recipes/{id}/draft` - Draft a compiled revision with an AI model (503 without an API key). When the newest revision is already a draft it is returned and no model is called, unless the body has `new_draft` true
- `POST /api/recipes/{id}/cook-logs` - Save the step timings of one finished cook. Sending the same cook again replaces them
- `GET /health` - Health check endpoint

## Configuration

Environment variables (optional):

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | 3000 | Server port |
| `DATABASE_PATH` | /data/recipes.db | SQLite database path |
| `ANTHROPIC_API_KEY` | none | Key for AI drafts. Without it drafting is off and everything else works |
| `COOKBOOK_MODEL` | claude-opus-5-6 | Claude model that writes drafts |
| `COOKBOOK_HOSTS` | none | Names the app answers at, comma separated, without a port. `localhost` and plain IP addresses always work; a name such as `cook.example` must be listed here or every page and request except `/health` is refused. A proxy must pass the `Host` header on unchanged |

Drafting sends the recipe's title, servings, times, ingredients and instructions to Anthropic, and nothing else. The default model needs an account that allows 30-day data retention. With Docker Compose, put the key in a `.env` file next to `docker-compose.yml`.

## Project Structure

```
cookbook/
├── app/
│   ├── api/
│   │   ├── compiled_recipes.py  # Compiled recipe endpoints
│   │   ├── cook_logs.py     # Saves how long the steps really took
│   │   └── recipes.py       # Recipe API endpoints
│   ├── compiler/            # Compiled recipe format and validator
│   ├── fixtures/recipes/    # Example compiled recipes
│   ├── models/
│   │   ├── compiled_recipe.py   # Compiled recipe revisions
│   │   ├── cook_log.py      # Step timings of finished cooks
│   │   └── recipe.py        # Recipe database model
│   ├── services/
│   │   ├── anthropic_model.py   # Calls Claude
│   │   ├── compiled_recipes.py  # Saves and finds revisions
│   │   ├── drafting.py      # Drafts a compiled recipe with an AI model
│   │   ├── page_fetcher.py  # Fetches linked pages, public addresses only
│   │   └── scraper.py       # Reads the recipe from a page
│   ├── config.py            # Application configuration
│   ├── database.py          # Database connection
│   ├── main.py              # FastAPI application
│   ├── schemas.py           # Pydantic schemas
│   └── seed.py              # Adds the example recipes
├── static/
│   ├── css/
│   │   └── style.css        # Application styles
│   ├── js/
│   │   ├── engine/          # Scaling, formatting, step order and learned times, no DOM access
│   │   ├── app.js           # On every page: sends cook logs that are still waiting
│   │   ├── ask.js           # Asks the server, with errors in plain words
│   │   ├── cook-device.js   # Wake lock and timer sound, both optional
│   │   ├── cook-log.js      # Sends finished cooks, and keeps them until that worked
│   │   ├── cook-page.js     # Cook screen: shows the session and sends taps to it
│   │   ├── cook-session.js  # A cook in progress: taps, undo, saving, no DOM access
│   │   ├── cook-view.js     # What the cook screen shows, no DOM access
│   │   ├── edit-page.js     # Correction page: checking, saving and warnings
│   │   ├── home-page.js     # Home page: list, search, show more and delete
│   │   ├── import-page.js   # Import page: saving, drafting and trying again
│   │   ├── recipe-form.js   # A compiled recipe as an editable form, no DOM access
│   │   ├── recipe-text.js   # Splits pasted text into its parts, no DOM access
│   │   ├── recipe-page.js   # Recipe page: loading and controls
│   │   └── recipe-view.js   # What the recipe page shows, no DOM access
│   └── vendor/              # Third-party scripts, with their licences
├── templates/
│   ├── _timeline.html       # Timeline, shared by two pages
│   ├── base.html            # Base template
│   ├── cook.html            # Cook screen
│   ├── edit.html            # Correction page
│   ├── import.html          # Import page
│   ├── index.html           # Home page
│   └── recipe.html          # Recipe detail page
├── tests/                   # Python tests
│   └── js/                  # JavaScript tests
├── scripts/
│   └── test.sh              # Runs all tests
├── data/                    # Database storage (created at runtime)
├── .dockerignore
├── .env.example
├── .gitignore
├── docker-compose.yml
├── Dockerfile
├── PRD.md                   # Product requirements
├── README.md
├── package.json             # JavaScript test command
├── requirements-dev.txt     # Test dependencies
└── requirements.txt
```

## Technical Stack

- **Backend**: FastAPI (Python)
- **Database**: SQLite with SQLAlchemy ORM
- **Scraping**: recipe-scrapers library
- **Frontend**: HTML/CSS with Alpine.js
- **Templating**: Jinja2
- **Container**: Docker

## Development

### Running Tests

```bash
scripts/test.sh
```

This runs the Python tests (`tests/`) and the JavaScript tests (`tests/js/`), and fails if either fails. You need [uv](https://docs.astral.sh/uv/) and Node.js 22 or newer. uv fetches Python 3.11 and the pinned requirements itself, so there is nothing to install first.

The tests use a temporary database and never reach a live site or a live AI model.

### Database Migrations

Database schema is automatically created on first run. For schema changes:

```bash
# Generate migration
alembic revision --autogenerate -m "Description"

# Apply migration
alembic upgrade head
```

## Troubleshooting

### Recipe Won't Scrape

- Verify the URL is accessible
- Check if the site is supported by recipe-scrapers
- Some sites may block automated scraping
- Try accessing the recipe in a browser first, then copy its text and use "Paste text"

### Database Issues

- Ensure the `/data` directory has proper permissions
- Delete `data/recipes.db` to reset the database
- Check Docker volume mounts are configured correctly

### Port Already in Use

Change the port in docker-compose.yml or use a different port:
```bash
docker-compose run -p 8080:3000 recipe-manager
```

## Contributing

This is a personal project. Feel free to fork and modify for your needs.

## License

MIT License - See LICENSE file for details

## Roadmap

### Phase 2 - Enhanced UX
- [ ] Advanced search (fuzzy matching)
- [ ] Tag-based filtering
- [ ] Image caching/optimization
- [ ] Improved mobile experience

### Phase 3 - Polish
- [ ] Recipe export (PDF/JSON)
- [ ] Backup/restore functionality
- [ ] Bulk import from file
- [x] Recipe editing after ingestion

### Future Considerations
- Meal planning features
- Shopping list generation
- Recipe notes and ratings
- Multi-user support with authentication

## Support

For issues, questions, or contributions, please open an issue on GitHub.
