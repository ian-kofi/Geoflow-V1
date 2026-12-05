import pytest
from spatial.common import InputError
from spatial import webdata


@pytest.mark.parametrize("url", ["http://localhost:8000/docs", "http://127.0.0.1/x.geojson", "http://10.0.0.5/a.csv",
                                 "http://192.168.1.1/", "http://169.254.169.254/latest/meta-data/", "http://[::1]/"])
def test_private_addresses_are_refused(url):
    with pytest.raises(InputError, match="private network"):
        webdata.check_link(url)


@pytest.mark.parametrize("url", ["ftp://example.com/a.csv", "file:///C:/Windows/win.ini", "example.com/a.csv", ""])
def test_only_web_links(url):
    with pytest.raises(InputError, match="http"):
        webdata.check_link(url)


class Reply:
    def __init__(self, headers):
        self.headers = headers


def test_file_names_come_from_the_link_or_the_type():
    assert webdata._name("https://x.org/data/countries.geojson?v=2", Reply({})) == "countries.geojson"
    assert webdata._name("https://x.org/api/items", Reply({"Content-Type": "application/geo+json"})) == "items.geojson"
    assert webdata._name("https://x.org/get", Reply({"Content-Disposition": 'attachment; filename="rivers.zip"'})) == "rivers.zip"
    assert webdata._name("https://x.org/../../etc/passwd", Reply({})) == "passwd"


def test_a_kept_copy_is_reused(tmp_path, monkeypatch):
    monkeypatch.setattr(webdata, "DOWNLOAD_DIR", str(tmp_path))
    calls = []
    class Fake:
        is_redirect, status_code, reason = False, 200, "OK"
        headers = {"Content-Type": "text/csv"}
        def iter_content(self, n): return [b"a,b\n1,2\n"]
        def close(self): pass
    monkeypatch.setattr(webdata, "check_link", lambda url: None)
    monkeypatch.setattr(webdata.requests, "get", lambda *a, **k: calls.append(a) or Fake())
    path, fresh = webdata.download("https://x.org/t.csv")
    assert fresh and open(path).read() == "a,b\n1,2\n"
    assert webdata.download("https://x.org/t.csv") == (path, False) and len(calls) == 1
    assert webdata.download("https://x.org/t.csv", "2")[1] is True and len(calls) == 2
