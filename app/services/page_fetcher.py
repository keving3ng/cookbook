"""Fetches web pages that people link to, without reaching into private networks"""
import http.client
import ipaddress
import re
import socket
import ssl
import threading
import time
import zlib
from dataclasses import dataclass
from typing import Optional
from urllib.parse import SplitResult, quote, urljoin, urlsplit, urlunsplit

from bs4.dammit import EncodingDetector

TOTAL_SECONDS = 20.0  # For everything after looking up the name, including redirects
CONNECT_SECONDS = 5.0  # For each address of a site
MAX_BYTES = 5_000_000  # Also after unpacking
MAX_REDIRECTS = 5

HEADERS = {
    # Many recipe sites turn away anything that does not look like a browser.
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:86.0) Gecko/20100101 Firefox/86.0",
    "Accept": "text/html,application/xhtml+xml",
    "Accept-Language": "en",
    "Accept-Encoding": "gzip",
    "Connection": "close",
}

_PORTS = {"http": 80, "https": 443}
_HOST = re.compile(r"[a-z0-9._-]+")


class FetchFailed(ValueError):
    """The page could not be fetched. The message is plain text for the cook"""


@dataclass(frozen=True)
class Page:
    url: str  # Where the redirects ended
    html: str


def clean_link(link: str) -> str:
    """
    Return the link in one standard form, without its #fragment

    Raises FetchFailed for anything but a web address.
    """
    try:
        parts = urlsplit(link.strip())
        if parts.scheme not in _PORTS:
            raise FetchFailed("Only links that start with http:// or https:// can be read.")
        port = parts.port
        host = _ascii_host(parts.hostname or "")
    except FetchFailed:
        raise
    except ValueError:
        raise FetchFailed("That is not a web address. Check the link.") from None
    if parts.username is not None or parts.password is not None:
        raise FetchFailed("Links that hold a user name or password cannot be read.")
    netloc = f"[{host}]" if ":" in host else host
    if port is not None and port != _PORTS[parts.scheme]:
        netloc += f":{port}"
    # Percent signs are kept, so what is already escaped stays as it is.
    path = quote(parts.path or "/", safe="/%:@!$&'()*+,;=~")
    query = quote(parts.query, safe="/%:@!$&'()*+,;=~?")
    return urlunsplit((parts.scheme, netloc, path, query, ""))


def _ascii_host(host: str) -> str:
    """The host as it is looked up. Raises ValueError if it cannot be one"""
    if ":" in host:
        return str(ipaddress.IPv6Address(host))
    host = host.encode("idna").decode("ascii").lower()
    if not _HOST.fullmatch(host):
        raise ValueError(host)
    return host


def fetch_page(link: str) -> Page:
    """Fetch a web page. Raises FetchFailed, with a message for the cook"""
    deadline = time.monotonic() + TOTAL_SECONDS
    url = clean_link(link)
    for _ in range(MAX_REDIRECTS + 1):
        result = _fetch_once(url, deadline)
        if isinstance(result, Page):
            return result
        # Each new address goes through the same checks as the first.
        url = clean_link(result)
    raise FetchFailed("That link keeps redirecting to other pages.")


def _fetch_once(url: str, deadline: float) -> "Page | str":
    """Return the page, or the address it redirects to"""
    parts = urlsplit(url)
    connection = _Connection(parts, _public_addresses(parts), deadline)
    response = None
    try:
        connection.request("GET", urlunsplit(("", "", parts.path, parts.query, "")), headers=HEADERS)
        response = connection.getresponse()
        location = response.getheader("Location")
        if response.status in (301, 302, 303, 307, 308) and location:
            try:
                return urljoin(url, location)
            except ValueError:
                raise FetchFailed("That link redirects to something that is not a web address.") from None
        _check_answer(response)
        body = _read_body(response)
        # Cutting the connection at the deadline looks like the end of the page.
        connection.check_deadline()
    except (OSError, http.client.HTTPException, zlib.error) as error:
        connection.check_deadline()
        if isinstance(error, TimeoutError):
            raise FetchFailed("The site took too long to answer.") from None
        if isinstance(error, ssl.SSLError):
            raise FetchFailed("No secure connection to the site could be made.") from None
        raise FetchFailed("The site could not be reached, or it stopped answering.") from None
    finally:
        if response:
            response.close()
        connection.release()
    # recipe-scrapers would fetch the link again by itself if it were given an empty page.
    if not body.strip():
        raise FetchFailed("The site sent an empty page.")
    return Page(url, _decode(body, response.headers.get_content_charset()))


def _public_addresses(parts: SplitResult) -> list[str]:
    """Look up the host once. The connection then uses these addresses and no others"""
    host = parts.hostname
    try:
        addresses = [str(ipaddress.ip_address(host))]
    except ValueError:
        try:
            found = socket.getaddrinfo(
                host, parts.port or _PORTS[parts.scheme], type=socket.SOCK_STREAM
            )
        except (OSError, UnicodeError):
            raise FetchFailed("That site could not be found. Check the link.") from None
        addresses = list(dict.fromkeys(entry[4][0] for entry in found))
    if not addresses or not all(_is_public(address) for address in addresses):
        raise FetchFailed("That link leads to a private or local network, so it was not opened.")
    return addresses


def _is_public(text: str) -> bool:
    address = ipaddress.ip_address(text)
    if isinstance(address, ipaddress.IPv6Address):
        # These carry an IPv4 address inside, which may be a private one.
        if address.ipv4_mapped or address.sixtofour or address.teredo or address.is_site_local:
            return False
    return address.is_global and not address.is_multicast and not address.is_reserved


def _open_socket(address: str, port: int, timeout: float) -> socket.socket:
    """The only place that connects to a site. Tests replace it"""
    return socket.create_connection((address, port), timeout=timeout)


def _secure(sock: socket.socket, host: str) -> ssl.SSLSocket:
    return ssl.create_default_context().wrap_socket(
        sock, server_hostname=host, do_handshake_on_connect=False
    )


class _Connection(http.client.HTTPConnection):
    """Connects only to the given addresses, and is cut off at the deadline"""

    def __init__(self, parts: SplitResult, addresses: list[str], deadline: float):
        self.default_port = _PORTS[parts.scheme]
        super().__init__(parts.hostname, parts.port or self.default_port)
        self._secure = parts.scheme == "https"
        self._addresses = addresses
        self._deadline = deadline
        self._timer: Optional[threading.Timer] = None

    def check_deadline(self) -> None:
        if time.monotonic() >= self._deadline:
            raise FetchFailed("The site took too long to answer.")

    def connect(self) -> None:
        sock = self._connect_to_any()
        if self._secure:
            # The handshake waits until the timer below is running.
            sock = _secure(sock, self.host)
        self.sock = sock
        # A socket timeout starts again with every byte, so a slow site could hold on forever.
        self._timer = threading.Timer(max(0.0, self._deadline - time.monotonic()), _cut, [sock])
        self._timer.daemon = True
        self._timer.start()
        if isinstance(sock, ssl.SSLSocket):
            sock.do_handshake()

    def _connect_to_any(self) -> socket.socket:
        failure: OSError = OSError("no address")
        for address in self._addresses:
            self.check_deadline()
            timeout = min(CONNECT_SECONDS, self._deadline - time.monotonic())
            try:
                sock = _open_socket(address, self.port, timeout)
            except OSError as error:
                failure = error
                continue
            sock.settimeout(TOTAL_SECONDS)
            return sock
        raise failure

    def release(self) -> None:
        """Not `close`, which http.client itself calls before the body has been read"""
        if self._timer:
            self._timer.cancel()
        self.close()


def _cut(sock: socket.socket) -> None:
    try:
        # Not SSLSocket.shutdown, which is not safe while another thread is reading.
        socket.socket.shutdown(sock, socket.SHUT_RDWR)
    except OSError:
        pass  # Already closed


def _check_answer(response: http.client.HTTPResponse) -> None:
    if response.status in (404, 410):
        raise FetchFailed("The site says that page does not exist.")
    if response.status != 200:
        raise FetchFailed(f"The site did not let us read the page (answer {response.status}).")
    if response.headers.get("Content-Type") and response.headers.get_content_type() not in (
        "text/html", "application/xhtml+xml",
    ):
        raise FetchFailed("That link is not a web page.")


def _read_body(response: http.client.HTTPResponse) -> bytes:
    encoding = (response.getheader("Content-Encoding") or "identity").strip().lower()
    if encoding not in ("identity", "gzip", "x-gzip"):
        raise FetchFailed("The site sent the page in a form that could not be read.")
    unzip = None if encoding == "identity" else zlib.decompressobj(wbits=31)
    received = 0
    body = bytearray()
    while chunk := response.read(65_536):
        received += len(chunk)
        # The limit stops a small file from unpacking into a huge one.
        body += unzip.decompress(chunk, MAX_BYTES + 1 - len(body)) if unzip else chunk
        if max(received, len(body)) > MAX_BYTES:
            raise FetchFailed("That page is too large to read.")
    if response.length or (unzip and received and not unzip.eof):
        raise http.client.IncompleteRead(bytes(body))
    return bytes(body)


def _decode(body: bytes, charset: Optional[str]) -> str:
    for encoding in (charset, EncodingDetector.find_declared_encoding(body, is_html=True)):
        try:
            if encoding:
                return body.decode(encoding, "replace")
        except (LookupError, UnicodeError):
            continue  # The page names an encoding that does not exist
    return body.decode("utf-8", "replace")
