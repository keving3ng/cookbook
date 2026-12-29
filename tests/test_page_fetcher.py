"""Tests for fetching linked pages. FakeSite in conftest.py answers with raw HTTP."""
import gzip
import socket
import ssl
import time

import pytest

from app.services import page_fetcher
from app.services.page_fetcher import FetchFailed, clean_link, fetch_page

URL = "https://example.com/pie"
PRIVATE = "private or local network"


def test_a_page_is_fetched_from_the_address_that_was_checked(fake_site):
    fake_site.add(URL, "<p>Pie</p>")
    fake_site.addresses["example.com"] = ["93.184.216.34"]
    page = fetch_page(URL)
    assert (page.url, page.html) == (URL, "<p>Pie</p>")
    assert fake_site.connected == ["93.184.216.34"]


@pytest.mark.parametrize(
    "host",
    [
        "127.0.0.1", "10.0.0.1", "[::1]", "172.16.0.1", "192.168.1.1", "169.254.169.254", "0.0.0.0",
        "100.64.0.1", "224.0.0.1", "[fe80::1]", "[fd00::1]", "[::ffff:127.0.0.1]",
        "[::ffff:10.0.0.1]", "[64:ff9b::7f00:1]", "[2002:7f00:1::]", "[::]", "127.0.0.1:8080",
    ],
)
def test_private_addresses_are_refused(client, fake_site, host):
    response = client.post("/api/recipes", json={"url": f"http://{host}/"})
    assert response.status_code == 400
    assert PRIVATE in response.json()["detail"]

    fake_site.add(URL, location=f"http://{host}/")
    response = client.post("/api/recipes", json={"url": URL})
    assert response.status_code == 400
    assert PRIVATE in response.json()["detail"]

    assert fake_site.connected == ["93.184.216.1"]  # Only the public one
    assert client.get("/api/recipes").json()["total"] == 0


# Lookups also turn odd spellings such as 2130706433 or 127.1 into an address.
@pytest.mark.parametrize("found", [["127.0.0.1"], ["93.184.216.34", "10.0.0.1"], ["fe80::1%eth0"]])
@pytest.mark.parametrize("host", ["inside.example", "2130706433", "127.1", "localhost"])
def test_names_that_lead_to_a_private_address_are_refused(fake_site, host, found):
    fake_site.addresses[host] = found
    with pytest.raises(FetchFailed, match=PRIVATE):
        fetch_page(f"http://{host}/")
    assert fake_site.connected == []


@pytest.mark.parametrize(
    "link",
    [
        "ftp://example.com/x", "file:///etc/passwd", "javascript:alert(1)", "example.com", "",
        "http://", "http://[::1", "http://a:b@example.com/", "http://example.com:99999/",
        "http://exa mple.com/", "http://example.com\\@127.0.0.1/", f"http://{'a' * 64}.com/",
    ],
)
def test_other_links_are_refused(fake_site, link):
    with pytest.raises(FetchFailed):
        fetch_page(link)
    fake_site.add(URL, location=link or "ftp:")
    if "://" in link:
        with pytest.raises(FetchFailed):
            fetch_page(URL)
    assert "93.184.216.2" not in fake_site.connected


@pytest.mark.parametrize(
    "link, clean",
    [
        (" HTTP://Example.COM:80#top ", "http://example.com/"),
        ("https://example.com:8443/a%20b/é?q=ü&x=1", "https://example.com:8443/a%20b/%C3%A9?q=%C3%BC&x=1"),
        ("https://bücher.example/", "https://xn--bcher-kva.example/"),
        ("http://[2606:4700:0:0::1111]/", "http://[2606:4700::1111]/"),
    ],
)
def test_links_have_one_form(link, clean):
    assert clean_link(link) == clean
    assert clean_link(clean) == clean


def test_redirects_are_followed(fake_site):
    fake_site.add("http://example.com/a", location="/b?x=1")
    fake_site.add("http://example.com/b?x=1", location="https://other.example/c")
    fake_site.add("https://other.example/c", "Pie")
    page = fetch_page("http://example.com/a")
    assert (page.url, page.html) == ("https://other.example/c", "Pie")


def test_endless_redirects_stop(fake_site):
    fake_site.add(URL, location=URL)
    with pytest.raises(FetchFailed, match="keeps redirecting"):
        fetch_page(URL)
    assert len(fake_site.calls) == page_fetcher.MAX_REDIRECTS + 1


def test_the_next_address_is_tried_when_one_does_not_answer(fake_site, monkeypatch):
    fake_site.add(URL, "Pie")
    fake_site.addresses["example.com"] = ["2606:4700::1111", "93.184.216.34"]

    def open_socket(address, port, timeout):
        if ":" in address:
            raise OSError("no IPv6 here")
        return fake_site.open_socket(address, port, timeout)

    monkeypatch.setattr(page_fetcher, "_open_socket", open_socket)
    assert fetch_page(URL).html == "Pie"


GZIP = ["Content-Encoding: gzip"]


@pytest.mark.parametrize(
    "answer, reason",
    [
        ({"status": 404}, "does not exist"),
        ({"status": 403, "body": "Go away"}, "answer 403"),
        ({"body": "%PDF", "headers": ["Content-Type: application/pdf"]}, "not a web page"),
        ({"body": "x" * 1001}, "too large"),
        ({"body": gzip.compress(b"x" * 1_000_000), "headers": GZIP}, "too large"),
        ({"body": gzip.compress(b"Pie")[:-9], "headers": GZIP}, "stopped answering"),
        ({"body": "Pie", "headers": GZIP}, "stopped answering"),
        ({"body": "Pie", "headers": ["Content-Encoding: br"]}, "could not be read"),
        ({"raw": b"HTTP/1.1 200 OK\r\nContent-Length: 500\r\n\r\nHalf"}, "stopped answering"),
        ({"raw": b"SSH-2.0\r\n"}, "could not be reached"),
        ({"body": " "}, "empty page"),
    ],
)
def test_answers_that_are_not_a_whole_page_fail(fake_site, monkeypatch, answer, reason):
    monkeypatch.setattr(page_fetcher, "MAX_BYTES", 1000)
    fake_site.add(URL, **answer)
    with pytest.raises(FetchFailed, match=reason):
        fetch_page(URL)


@pytest.mark.parametrize("start", [b"", b"HTTP/1.1 200 OK\r\nX: ", b"HTTP/1.1 200 OK\r\n\r\n"])
def test_a_site_that_trickles_is_cut_off(fake_site, monkeypatch, start):
    monkeypatch.setattr(page_fetcher, "TOTAL_SECONDS", 0.3)

    def trickle(sock):
        sock.sendall(start)
        while start:
            sock.sendall(b"x")
            time.sleep(0.02)
        sock.recv(1)  # Says nothing until the fetcher hangs up

    fake_site.answers[URL] = trickle
    began = time.monotonic()
    with pytest.raises(FetchFailed, match="too long"):
        fetch_page(URL)
    assert time.monotonic() - began < 3


@pytest.mark.parametrize(
    "error, reason",
    [
        (socket.gaierror("unknown"), "could not be found"),
        (ssl.SSLCertVerificationError("expired"), "secure connection"),
        (TimeoutError(), "too long"),
        (ConnectionRefusedError(), "could not be reached"),
    ],
)
def test_connection_failures_are_explained(fake_site, monkeypatch, error, reason):
    def fail(*args, **kwargs):
        raise error

    target = (socket, "getaddrinfo") if reason == "could not be found" else (page_fetcher, "_open_socket")
    monkeypatch.setattr(*target, fail)
    with pytest.raises(FetchFailed, match=reason):
        fetch_page(URL)


@pytest.mark.parametrize(
    "body, headers",
    [
        ("Crème".encode("latin-1"), ["Content-Type: text/html; charset=ISO-8859-1"]),
        ('<meta charset="iso-8859-1">Crème'.encode("latin-1"), []),
        ("Crème".encode(), ["Content-Type: text/html; charset=nonsense"]),
        (gzip.compress("Crème".encode()), GZIP),
    ],
    ids=["header", "meta", "unknown", "gzip"],
)
def test_the_page_is_decoded(fake_site, body, headers):
    fake_site.add(URL, body, headers=headers)
    assert fetch_page(URL).html.endswith("Crème")
