from ipaddress import ip_address
from typing import Optional
from urllib.parse import urlsplit

from fastapi import Request

from app import config

READ_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
LOCAL_NAMES = frozenset({"localhost"})
CROSS_SITE = "cross-site"
HEALTH_PATH = "/health"
FOREIGN_WRITE = "This request came from a page on another site, so it was refused."
UNKNOWN_HOST = (
    "This address is not one the app is set to answer at. "
    "Open the app by its IP address, or add the name to COOKBOOK_HOSTS."
)


def _host_name(netloc: str) -> str:
    try:
        return (urlsplit(f"//{netloc}").hostname or "").lower()
    except ValueError:
        return ""


def _is_ip_address(name: str) -> bool:
    try:
        ip_address(name)
    except ValueError:
        return False
    return True


def _is_known_host(name: str) -> bool:
    return name in LOCAL_NAMES or name in config.COOKBOOK_HOSTS or _is_ip_address(name)


def _origin_netloc(origin: str) -> str:
    try:
        return urlsplit(origin).netloc.lower()
    except ValueError:
        return ""


def request_refusal(request: Request) -> Optional[str]:
    if request.scope["path"] == HEALTH_PATH:
        return None
    host = request.headers.get("host", "")
    if not _is_known_host(_host_name(host)):
        return UNKNOWN_HOST
    if request.method in READ_METHODS:
        return None
    origin = request.headers.get("origin")
    if origin is None:
        return FOREIGN_WRITE if request.headers.get("sec-fetch-site") == CROSS_SITE else None
    return None if _origin_netloc(origin) == host.lower() else FOREIGN_WRITE
