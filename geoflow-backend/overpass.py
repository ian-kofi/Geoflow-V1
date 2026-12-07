"""A small client for Overpass, the service that answers questions about OpenStreetMap data.

We don't use osmnx's own download here for two reasons. When a server is busy, osmnx keeps
retrying forever, so a node could sit there for ten minutes or more. It also downloads the
points of each road separately, which is slow.

Instead, the same query is sent to all the public Overpass servers at once and we take
whichever answers first. Any one of them is often overloaded, but it's rare for all of them
to be busy at the same time. If they are, we wait a little and try again. Answers are saved
in cache/overpass so the same question is only asked once.
"""
import os
import json
import time
import hashlib
from concurrent.futures import ThreadPoolExecutor, as_completed
from urllib.parse import urljoin

import requests
import geopandas as gpd
from shapely.geometry import LineString, Polygon
from shapely.ops import polygonize, unary_union

HEADERS = {"User-Agent": "GeoFlowApp/1.0"}
OVERPASS_URLS = [u for u in [
    os.environ.get("GEOFLOW_OVERPASS_URL"),
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
] if u]
# Every query tells Overpass how long it might take. Busy servers run short queries sooner,
# so small areas ask for less time.
SMALL_AREA_DEG2 = 0.5
SMALL_QUERY_TIMEOUT = 90
LARGE_QUERY_TIMEOUT = 180
RETRY_WAITS = (0, 10, 25)        # seconds to wait before each round of attempts
CACHE_DIR = os.path.join("cache", "overpass")
RETRYABLE_STATUS = (429, 502, 503, 504)   # "too many requests" and "server busy" replies


class OverpassBusy(RuntimeError):
    """Every Overpass server was busy, even after waiting and trying again."""


def _selector(key, values):
    """The Overpass filter for one tag, for example ["highway"~"^(primary|secondary)$"]."""
    if values is True:
        return f'["{key}"]'
    return f'["{key}"~"^({"|".join(values)})$"]'


def build_query(tags, south, west, north, east, polygons=False):
    """Writes the Overpass query for these tags inside a box. Returns (query, time limit in seconds).

    Lines like roads come back as "ways". With polygons=True, multipolygon relations are asked
    for as well, because large buildings are often mapped that way.
    """
    bbox = f"({south:.6f},{west:.6f},{north:.6f},{east:.6f})"
    area = abs(north - south) * abs(east - west)
    timeout = SMALL_QUERY_TIMEOUT if area <= SMALL_AREA_DEG2 else LARGE_QUERY_TIMEOUT
    parts = []
    for key, values in tags.items():
        sel = _selector(key, values)
        parts.append(f"way{sel}{bbox};")
        if polygons:
            parts.append(f'relation{sel}["type"="multipolygon"]{bbox};')
    # "out geom" puts the coordinates in the answer directly. "qt" means unsorted, which is
    # less work for the server.
    return f"[out:json][timeout:{timeout}];({''.join(parts)});out geom qt;", timeout


def _attempt(url, query, timeout):
    """Sends the query to one server and says how it went, as (status, details).

    The status is one of:
        "ok"     it worked, and details is the data
        "busy"   the server was overloaded, didn't answer or isn't working, worth trying the others
        "heavy"  the server gave up because the query was too big for it
        "error"  the server rejected the query itself (HTTP 400)
    """
    host = url.split("/")[2]
    started = time.time()
    send = lambda to: requests.post(to, data={"data": query}, headers=HEADERS, timeout=(10, timeout + 30),
                                    allow_redirects=False)
    try:
        response = send(url)
        if response.is_redirect:  # requests would follow a 301 or 302 as a GET and drop the query
            response = send(urljoin(url, response.headers["location"]))
    except requests.RequestException as e:
        return "busy", f"{host}: {type(e).__name__}"
    if response.status_code in RETRYABLE_STATUS:
        return "busy", f"{host}: HTTP {response.status_code}"
    if response.status_code == 400:
        return "error", f"{host}: {response.text[:200]}"
    if response.status_code != 200:   # a moved or broken mirror: the other servers may still answer
        return "busy", f"{host}: HTTP {response.status_code}"
    try:
        data = response.json()
    except ValueError:
        return "busy", f"{host}: invalid response"
    remark = data.get("remark", "")
    if "runtime error" in remark:
        return "heavy", remark.split(":", 1)[-1].strip()[:120]
    print(f"Overpass: {len(data.get('elements', []))} elements from {host} in {time.time() - started:.1f}s")
    return "ok", data


def _post(query, timeout):
    """Asks every server at once and returns the first good answer (or a saved one)."""
    cache_path = os.path.join(CACHE_DIR, hashlib.sha1(query.encode()).hexdigest() + ".json")
    if os.path.exists(cache_path):
        with open(cache_path, encoding="utf-8") as f:
            return json.load(f)

    errors = []
    # Two servers giving the same hopeless answer settles it; one could just be misbehaving
    agree = min(2, len(OVERPASS_URLS))
    for round_no, wait in enumerate(RETRY_WAITS, start=1):
        if wait:
            print(f"Overpass busy; retrying in {wait}s (round {round_no}/{len(RETRY_WAITS)})")
            time.sleep(wait)
        errors, heavy, rejected = [], [], []
        # Not a `with` block on purpose: leaving one would wait for the slower servers to finish
        # as well, when we only need the first answer.
        pool = ThreadPoolExecutor(max_workers=len(OVERPASS_URLS))
        try:
            futures = [pool.submit(_attempt, url, query, timeout) for url in OVERPASS_URLS]
            for future in as_completed(futures):
                status, payload = future.result()
                if status == "ok":
                    os.makedirs(CACHE_DIR, exist_ok=True)
                    with open(cache_path, "w", encoding="utf-8") as f:
                        json.dump(payload, f)
                    return payload
                {"heavy": heavy, "error": rejected}.get(status, errors).append(payload)
        finally:
            pool.shutdown(wait=False, cancel_futures=True)

        # No server answered. If they agree the query is wrong or too big, waiting won't help.
        if len(rejected) >= agree:
            raise RuntimeError(f"Overpass rejected the query ({rejected[0]})")
        if len(heavy) >= agree:
            raise RuntimeError(f"Overpass could not finish the query for this area ({heavy[0]}). "
                               "Try a smaller area or a lighter layer such as highways.")

    raise OverpassBusy("OpenStreetMap Overpass servers are all busy right now "
                       f"({'; '.join(errors)}). Try again in a few minutes.")


def _relation_polygon(element):
    """Builds the shape of a multipolygon relation: its outer rings minus any holes."""
    outers = [LineString([(p["lon"], p["lat"]) for p in m["geometry"]])
              for m in element.get("members", [])
              if m.get("role") == "outer" and len(m.get("geometry") or []) >= 2]
    inners = [LineString([(p["lon"], p["lat"]) for p in m["geometry"]])
              for m in element.get("members", [])
              if m.get("role") == "inner" and len(m.get("geometry") or []) >= 2]
    if not outers:
        return None
    shell = unary_union(list(polygonize(outers)))
    if inners:
        shell = shell.difference(unary_union(list(polygonize(inners))))
    return None if shell.is_empty else shell


def fetch_features(tags, south, north, west, east, polygons=False, keep=()):
    """Everything matching `tags` inside the box, as a GeoDataFrame in latitude and longitude.

    With polygons=True only closed shapes are kept (for buildings), otherwise lines.
    `keep` lists the tags to copy into columns, such as "name" or "highway".
    """
    data = _post(*build_query(tags, south, west, north, east, polygons))
    rows = []
    for el in data.get("elements", []):
        geom = None
        if el["type"] == "way" and len(el.get("geometry") or []) >= 2:
            coords = [(p["lon"], p["lat"]) for p in el["geometry"]]
            if polygons:
                if len(coords) >= 4 and coords[0] == coords[-1]:
                    geom = Polygon(coords)
            else:
                geom = LineString(coords)
        elif el["type"] == "relation" and polygons:
            geom = _relation_polygon(el)
        if geom is None or geom.is_empty:
            continue
        el_tags = el.get("tags", {})
        rows.append({**{k: el_tags.get(k) for k in keep}, "geometry": geom})

    if not rows:
        return gpd.GeoDataFrame({k: [] for k in keep}, geometry=[], crs="EPSG:4326")
    return gpd.GeoDataFrame(rows, geometry="geometry", crs="EPSG:4326")
