"""The Overpass client asks every server at once; one bad server must not spoil the answer."""
import json
import pytest
import overpass


class Reply:
    def __init__(self, status, body="", headers=None):
        self.status_code, self.text, self.headers = status, body, headers or {}
        self.is_redirect = status in (301, 302, 303, 307, 308) and "location" in self.headers

    def json(self):
        return json.loads(self.text)


GOOD = Reply(200, json.dumps({"elements": [{"type": "node", "id": 1}]}))
HEAVY = Reply(200, json.dumps({"elements": [], "remark": "runtime error: Query timed out"}))


@pytest.fixture
def servers(monkeypatch, tmp_path):
    """Each server's reply, by host; calls are recorded."""
    monkeypatch.setattr(overpass, "CACHE_DIR", str(tmp_path))
    monkeypatch.setattr(overpass, "RETRY_WAITS", (0, 0, 0))
    monkeypatch.setattr(overpass.time, "sleep", lambda s: None)
    monkeypatch.setattr(overpass, "OVERPASS_URLS", ["https://a/api", "https://b/api", "https://c/api"])
    replies, calls = {}, []

    def post(url, data=None, **kw):
        calls.append((url, data))
        reply = replies[url.split("/")[2]]
        return reply(url) if callable(reply) else reply
    monkeypatch.setattr(overpass.requests, "post", post)
    return replies, calls


def test_a_broken_server_does_not_stop_a_good_one(servers):
    replies, _ = servers
    replies.update(a=Reply(404, "Not Found"), b=Reply(500, "oops"), c=GOOD)
    assert overpass._post("q1", 30)["elements"][0]["id"] == 1


def test_a_redirect_keeps_the_query(servers):
    replies, calls = servers
    moved = lambda url: Reply(301, headers={"location": "https://c/new"}) if url == "https://a/api" else GOOD
    replies.update(a=moved, b=Reply(502), c=lambda url: GOOD if url == "https://c/new" else Reply(502))
    assert overpass._post("q2", 30)["elements"]
    assert ("https://c/new", {"data": "q2"}) in calls   # followed with the query, as a POST


def test_a_bad_query_is_reported_once_servers_agree(servers):
    replies, _ = servers
    replies.update(a=Reply(400, "parse error"), b=Reply(400, "parse error"), c=Reply(502))
    with pytest.raises(RuntimeError, match="rejected"):
        overpass._post("q3", 30)


def test_too_big_is_reported_not_called_busy_after_retries(servers):
    replies, calls = servers
    b_calls = []
    def b(url):  # busy at first, then also says the query is too big
        b_calls.append(url)
        return Reply(502) if len(b_calls) == 1 else HEAVY
    replies.update(a=HEAVY, b=b, c=Reply(502))
    with pytest.raises(RuntimeError, match="smaller area"):
        overpass._post("q4", 30)


def test_all_busy_says_so(servers):
    replies, calls = servers
    replies.update(a=Reply(502), b=Reply(504), c=Reply(200, "<html>"))
    with pytest.raises(overpass.OverpassBusy):
        overpass._post("q5", 30)
    assert len(calls) == 9   # three servers, three rounds
