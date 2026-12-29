from urllib.parse import urlsplit

from fastapi import Request

READ_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
FOREIGN_WRITE = "This request came from a page on another site, so it was refused."
CROSS_SITE = "cross-site"


def is_foreign_write(request: Request) -> bool:
    if request.method in READ_METHODS:
        return False
    origin = request.headers.get("origin")
    if origin is None:
        return request.headers.get("sec-fetch-site") == CROSS_SITE
    return urlsplit(origin).netloc.lower() != request.headers.get("host", "").lower()
