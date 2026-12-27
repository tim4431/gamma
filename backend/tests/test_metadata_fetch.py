"""ctx.fetch_metadata's failures: each one a FetchError saying what happened,
in the mapping order of registry_http._failure. No network: a fake opener
raises what urllib would, and a short read uses a real HTTPResponse. The
sentences are for a person to read: a test checks what they name (the host,
the status), not their wording."""

import http.client
from email.message import Message
from io import BytesIO
from urllib.error import HTTPError, URLError

import pytest

from gamma import registry_http
from gamma.net_guard import BlockedUrlError

URL = "https://export.arxiv.org/api/query?id=1"
HOST = "export.arxiv.org"


@pytest.fixture
def opener(monkeypatch):
    """``opener(answer)``: the next fetches get ``answer`` (raised when it is
    an exception, else returned, or called with the request); returns the
    list of (url, timeout) the fetches asked for."""
    calls = []
    monkeypatch.setattr(registry_http, "_cache", registry_http.BodyCache(1 << 20, 8))

    def install(answer):
        def load(request, timeout=None, **_):
            calls.append((request.full_url, timeout))
            if isinstance(answer, BaseException):
                raise answer
            return answer(request) if callable(answer) else answer
        monkeypatch.setattr(registry_http.net_guard, "guarded_urlopen", load)
        return calls
    return install


def fails(url=URL, **options):
    with pytest.raises(registry_http.FetchError) as caught:
        registry_http.fetch_metadata(url, **options)
    return caught.value


def headers(**values):
    message = Message()
    for name, value in values.items():
        message[name.replace("_", "-")] = value
    return message


def test_a_status_names_the_requested_host_and_a_numeric_retry_after(opener):
    # The 503 comes from a redirect's target; host stays what the package asked.
    answer = HTTPError("https://mirror.example.org/q", 503, "Busy", headers(Retry_After="7"), BytesIO())
    calls = opener(answer)
    error = fails()
    assert (error.kind, error.status, error.retry_after, error.host) == ("status", 503, 7, HOST)
    assert HOST in str(error) and "503" in str(error)
    assert error.__cause__ is answer and error.__cause__.code == 503
    assert isinstance(error, ValueError)
    assert calls == [(URL, 20)]

    opener(HTTPError(URL, 429, "Slow down", headers(Retry_After="Wed, 21 Oct 2026 07:28:00 GMT"), BytesIO()))
    error = fails()
    assert (error.status, error.retry_after) == (429, None)  # a date isn't a number of seconds
    opener(HTTPError(URL, 404, "Gone", None, BytesIO()))
    assert fails().retry_after is None


@pytest.mark.parametrize("raised", [TimeoutError("timed out"), URLError(TimeoutError("timed out"))])
def test_a_timeout_says_so(opener, raised):
    opener(raised)
    error = fails()
    assert (error.kind, error.host, error.status) == ("timeout", HOST, None)
    assert HOST in str(error)
    assert error.__cause__ is raised


@pytest.mark.parametrize("raised", [
    BlockedUrlError(f"cannot resolve host: {HOST}"),
    URLError(ConnectionRefusedError(111, "Connection refused")),
    ConnectionResetError(104, "Connection reset by peer"),
])
def test_what_never_reached_the_host_is_unreachable(opener, raised):
    opener(raised)
    error = fails()
    assert (error.kind, error.host) == ("unreachable", HOST)
    assert HOST in str(error)


@pytest.mark.parametrize("reason", [f"blocked internal address for {HOST}: 10.0.0.5", "blocked URL scheme: ftp"])
def test_a_refused_address_is_invalid(opener, reason):
    opener(BlockedUrlError(reason))
    error = fails()
    assert (error.kind, error.host) == ("invalid", HOST)
    if "internal" in reason:
        assert HOST in str(error)


def test_an_incomplete_read_is_broken(opener):
    opener(http.client.IncompleteRead(b"par", 10))
    error = fails()
    assert (error.kind, error.host) == ("broken", HOST) and HOST in str(error)
    assert isinstance(error.__cause__, http.client.IncompleteRead)


def test_a_path_that_isnt_ascii_is_invalid(opener):
    def send(request):
        # What http.client does before any socket: the request line must be ASCII.
        http.client.HTTPConnection(HOST).putrequest("GET", request.selector)
    opener(send)
    error = fails("https://export.arxiv.org/abs/π")
    assert (error.kind, error.host) == ("invalid", HOST)
    assert isinstance(error.__cause__, UnicodeError)


def test_a_malformed_bracketed_host_is_invalid_before_any_request(opener):
    calls = opener(b"never")
    error = fails("https://[::1/api")
    assert (error.kind, error.host) == ("invalid", None)
    assert calls == []


def test_an_oversize_body_is_refused_and_not_cached(opener, monkeypatch):
    monkeypatch.setattr(registry_http, "_MAX_BODY", 4)
    calls = opener(lambda request: BytesIO(b"too long"))
    error = fails(cache_seconds=60)
    assert (error.kind, error.host) == ("too_large", HOST) and HOST in str(error)
    fails(cache_seconds=60)
    assert len(calls) == 2


def test_lookups_off_fetch_nothing(opener, server_option):
    calls = opener(b"never")
    server_option("metadata_lookup", False)
    error = fails()
    assert (error.kind, error.host) == ("off", HOST)
    assert calls == []


class _Socket:
    def __init__(self, raw):
        self.raw = raw

    def makefile(self, mode):
        return BytesIO(self.raw)


def response(body, length):
    answer = http.client.HTTPResponse(_Socket(b"HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n%s" % (length, body)))
    answer.begin()
    return answer


def test_a_short_read_is_broken_and_not_cached(opener):
    # read(amt) returns the five bytes that came without raising; only
    # ``length`` says five more were owed.
    calls = opener(lambda request: response(b"hello", 10))
    assert fails(cache_seconds=60).kind == "broken"

    opener(lambda request: response(b"hello", 5))
    assert registry_http.fetch_metadata(URL, cache_seconds=60) == b"hello"
    assert registry_http.fetch_metadata(URL, cache_seconds=60) == b"hello"
    assert len(calls) == 2  # the broken answer was not cached; the whole one was
