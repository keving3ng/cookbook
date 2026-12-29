"""Drafts with Claude, through the official Anthropic SDK"""
import logging
from typing import Any, Optional

import anthropic

from app.services.drafting import DraftFailed, DraftTimedOut, Message

logger = logging.getLogger(__name__)

TIMEOUT_SECONDS = 180.0
# Includes the model's thinking. A long recipe needs about 5,000.
MAX_OUTPUT_TOKENS = 16_000


class AnthropicDraftModel:
    """A DraftModel. Errors never carry the key or the SDK's own message"""

    def __init__(
        self, api_key: str, model: str, http_client: Optional[anthropic.DefaultHttpxClient] = None
    ):
        self._model = model
        self._client = anthropic.Anthropic(
            api_key=api_key,
            timeout=anthropic.Timeout(TIMEOUT_SECONDS, connect=10.0),
            # The SDK also retries timeouts, which would multiply the wait and the cost.
            max_retries=0,
            http_client=http_client,
        )

    def reply(self, system: str, messages: list[Message], schema: dict[str, Any]) -> str:
        # `from None` keeps the SDK's error, and the request it holds, out of tracebacks.
        try:
            response = self._client.messages.create(
                model=self._model,
                max_tokens=MAX_OUTPUT_TOKENS,
                system=system,
                messages=[{"role": m.role, "content": m.text} for m in messages],
                output_config={"format": {"type": "json_schema", "schema": schema}},
            )
        except anthropic.APITimeoutError:
            raise DraftTimedOut("The AI model took too long to answer. Try again.") from None
        except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as error:
            self._log(error)
            raise DraftFailed(
                "The AI service did not accept the API key. Check ANTHROPIC_API_KEY."
            ) from None
        except anthropic.NotFoundError as error:
            self._log(error)
            raise DraftFailed(
                "The AI service does not know this model. Check COOKBOOK_MODEL."
            ) from None
        except anthropic.APIStatusError as error:
            self._log(error)
            if error.status_code == 429 or error.status_code >= 500:
                raise DraftFailed("The AI service is busy. Try again in a few minutes.") from None
            raise DraftFailed("The AI service did not accept the request.") from None
        except anthropic.APIConnectionError:
            raise DraftFailed("The AI service could not be reached. Try again.") from None
        except anthropic.AnthropicError as error:
            logger.warning("AI draft failed: %s", type(error).__name__)
            raise DraftFailed("The AI service sent an answer that could not be read.") from None

        if not isinstance(response, anthropic.types.Message):
            # The SDK hands back plain text when something in between sends a web page.
            raise DraftFailed("The AI service sent an answer that could not be read.")
        if response.stop_reason != "end_turn":
            logger.warning(
                "AI draft stopped early: %s, request %s", response.stop_reason, response._request_id
            )
        if response.stop_reason == "refusal":
            raise DraftFailed("The AI model declined to draft this recipe.")
        if response.stop_reason in ("max_tokens", "model_context_window_exceeded"):
            raise DraftFailed("The AI model's reply was cut off. This recipe may be too long to draft.")
        if response.stop_reason != "end_turn":
            raise DraftFailed("The AI model did not finish its reply. Try again.")
        return next((b.text for b in reversed(response.content) if b.type == "text"), "")

    @staticmethod
    def _log(error: anthropic.APIStatusError) -> None:
        logger.warning(
            "AI draft failed: %s, status %s, request %s",
            type(error).__name__, error.status_code, error.request_id,
        )
