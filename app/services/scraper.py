"""Recipe scraping service"""
import logging
import re
from typing import Dict, Any, Optional

from recipe_scrapers import SCRAPERS, scrape_html
from recipe_scrapers._utils import get_host_name

from app.limits import MAX_MINUTES, MAX_SERVINGS
from app.services.page_fetcher import Page, fetch_page

logger = logging.getLogger(__name__)

# These site scrapers make requests of their own, one of them to an address it finds in the
# page. They would bypass the checks in page_fetcher, so the general scraper is used instead.
_FETCHING_SCRAPERS = {"GoustoJson", "KptnCook", "MarleySpoon", "Woolworths"}


class RecipeScraperService:
    """Service for scraping recipe data from URLs"""

    @staticmethod
    def scrape_recipe(url: str) -> Dict[str, Any]:
        """
        Scrape recipe data from a URL

        Args:
            url: URL of the recipe page

        Returns:
            Dictionary containing recipe data. Its url is where the redirects ended

        Raises:
            ValueError: If the page or its recipe cannot be read, with a message for the cook
        """
        page = fetch_page(url)
        try:
            recipe_data = RecipeScraperService._read_page(page)
        except Exception as error:
            logger.info("No recipe read from a page: %s", type(error).__name__)
            raise ValueError("No recipe could be found on that page.") from None

        if not all(recipe_data[key] for key in ("title", "ingredients", "instructions")):
            raise ValueError("Only part of a recipe could be found on that page.")
        return recipe_data

    @staticmethod
    def _read_page(page: Page) -> Dict[str, Any]:
        """Read the recipe from a page that was already fetched"""
        fetches = {host for host, cls in SCRAPERS.items() if cls.__name__ in _FETCHING_SCRAPERS}
        host = get_host_name(page.url)
        scraper = scrape_html(page.html, org_url=None if host in fetches else page.url)
        return {
            "url": page.url,
            "title": RecipeScraperService._safe_get(scraper.title),
            "description": RecipeScraperService._safe_get(scraper.description),
            "ingredients": RecipeScraperService._safe_get(scraper.ingredients, []),
            "instructions": RecipeScraperService._safe_get_instructions(scraper),
            "prep_time": RecipeScraperService._safe_get_time(scraper.prep_time),
            "cook_time": RecipeScraperService._safe_get_time(scraper.cook_time),
            "servings": RecipeScraperService._safe_get_servings(scraper.yields),
            "images": RecipeScraperService._safe_get_images(scraper.image),
            "tags": RecipeScraperService._extract_tags(scraper),
        }

    @staticmethod
    def _safe_get(func, default=None):
        """Safely call a scraper function"""
        try:
            result = func() if callable(func) else func
            return result if result else default
        except:
            return default

    @staticmethod
    def _safe_get_instructions(scraper) -> list:
        """Safely get instructions as list"""
        try:
            instructions = scraper.instructions()
            if isinstance(instructions, str):
                # Split by newlines and clean up
                return [line.strip() for line in instructions.split('\n') if line.strip()]
            elif isinstance(instructions, list):
                return instructions
            return []
        except:
            return []

    @staticmethod
    def _up_to(maximum: int, number: int) -> Optional[int]:
        """The number, or None when it is too large to be true. The database may not hold it"""
        return number if number <= maximum else None

    @staticmethod
    def _safe_get_time(time_func) -> Optional[int]:
        """Safely get time in minutes"""
        try:
            time_val = time_func()
            if isinstance(time_val, int):
                return RecipeScraperService._up_to(MAX_MINUTES, time_val)
            return None
        except:
            return None

    @staticmethod
    def _safe_get_servings(yields_func) -> Optional[int]:
        """Safely extract servings number"""
        try:
            yields_val = yields_func()
            if isinstance(yields_val, int):
                return RecipeScraperService._up_to(MAX_SERVINGS, yields_val)
            if isinstance(yields_val, str):
                # Try to extract number from string like "4 servings"
                match = re.search(r'\d+', yields_val)
                if match:
                    return RecipeScraperService._up_to(MAX_SERVINGS, int(match.group()))
            return None
        except:
            return None

    @staticmethod
    def _safe_get_images(image_func) -> list:
        """Safely get images as list"""
        try:
            image = image_func()
            if image:
                return [image] if isinstance(image, str) else list(image)
            return []
        except:
            return []

    @staticmethod
    def _extract_tags(scraper) -> list:
        """Extract tags from recipe metadata"""
        tags = []
        try:
            # Try to get category
            category = RecipeScraperService._safe_get(scraper.category)
            if category:
                tags.append(category)

            # Try to get cuisine
            cuisine = RecipeScraperService._safe_get(scraper.cuisine)
            if cuisine:
                tags.append(cuisine)
        except:
            pass

        return tags
