"""The Web Data node: data from a link, like gpd.read_file(url) or pd.read_csv(url) in a notebook.

The file is downloaded once and kept, so later runs are quick and still work when the site is
down; the node's Download again button changes `refreshKey`, which fetches it afresh.

Because the server fetches whatever link it's given, links are checked first: only http and
https, and only to public internet addresses, so a link can't reach this computer or the
network it's on (localhost, 192.168.x.x, cloud metadata addresses and so on). Every redirect is
checked the same way. Downloads have a size and time limit.
"""
import hashlib
import ipaddress
import os
import re
import socket
from urllib.parse import unquote, urljoin, urlparse

import requests

from .common import InputError

DOWNLOAD_DIR = os.path.join("uploads", "web")
MAX_BYTES = 200 * 1024 * 1024    # 200 MB
TIMEOUT = (10, 60)               # seconds to connect, and to wait for each piece
MAX_REDIRECTS = 5
# What a server says it's sending, for links without a file extension
TYPES = {"geo+json": ".geojson", "json": ".geojson", "csv": ".csv", "tab-separated": ".tsv", "tiff": ".tif",
         "zip": ".zip", "kml": ".kml", "geopackage": ".gpkg", "spreadsheetml": ".xlsx", "ms-excel": ".xls",
         "flatgeobuf": ".fgb"}
KNOWN = (".geojson", ".json", ".gpkg", ".kml", ".fgb", ".zip", ".csv", ".tsv", ".xlsx", ".xls",
         ".tif", ".tiff", ".img", ".jp2")


def check_link(url):
    """Refuses links that aren't http or https, or that lead anywhere but the public internet."""
    parts = urlparse(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise InputError("Paste a web link that starts with http:// or https://.")
    try:
        addresses = {info[4][0] for info in socket.getaddrinfo(parts.hostname, parts.port or None)}
    except socket.gaierror:
        raise InputError(f"Couldn't find the site {parts.hostname}. Check the link.")
    for address in addresses:
        ip = ipaddress.ip_address(address.split("%")[0])
        if not ip.is_global or ip.is_multicast:
            # shortcut: the address is checked, then requests looks it up again, so a site that switches
            # its address in between (DNS rebinding) could slip through; pin the address if this runs as a public service.
            raise InputError(f"{parts.hostname} is on this computer or a private network, so Web Data won't fetch it. "
                             "Use a link to a public website.")


def _name(url, response):
    """A file name for the download: from the server's Content-Disposition, the link, or the type."""
    disposition = response.headers.get("Content-Disposition", "")
    match = re.search(r'filename\*?=(?:UTF-8\'\')?"?([^";]+)', disposition)
    name = unquote(match.group(1)) if match else unquote(os.path.basename(urlparse(url).path))
    name = re.sub(r"[^A-Za-z0-9._-]+", "_", name).strip("._") or "data"
    if not name.lower().endswith(KNOWN):
        kind = response.headers.get("Content-Type", "").lower()
        name += next((ext for key, ext in TYPES.items() if key in kind), "")
    return name[-120:]


def download(url, refresh_key=""):
    """The downloaded file's path, fetching it only if this link (and refresh key) hasn't been
    fetched before. Returns (path, fresh), fresh being False when the kept copy was used."""
    url = url.strip()
    folder = os.path.join(DOWNLOAD_DIR, hashlib.sha1(f"{url}\n{refresh_key}".encode()).hexdigest()[:16])
    if os.path.isdir(folder):
        kept = [f for f in os.listdir(folder) if not f.endswith(".part")]
        if kept:
            return os.path.join(folder, kept[0]), False

    current = url
    for _ in range(MAX_REDIRECTS + 1):
        check_link(current)
        try:
            response = requests.get(current, stream=True, timeout=TIMEOUT, allow_redirects=False,
                                    headers={"User-Agent": "GeoFlow"})
        except requests.RequestException as e:
            raise InputError(f"Couldn't download the link: {type(e).__name__}. Check it opens in a browser.")
        if response.is_redirect:
            current = urljoin(current, response.headers.get("Location", ""))
            response.close()
            continue
        break
    else:
        raise InputError("The link redirects too many times.")
    if response.status_code >= 400:
        raise InputError(f"The site answered {response.status_code} ({response.reason}). Check the link opens in a browser.")
    if int(response.headers.get("Content-Length") or 0) > MAX_BYTES:
        raise InputError(f"The file is bigger than {MAX_BYTES // 2**20} MB, the most Web Data downloads.")

    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, _name(current, response))
    size = 0
    try:
        with open(path + ".part", "wb") as f:
            for chunk in response.iter_content(1 << 16):
                size += len(chunk)
                if size > MAX_BYTES:
                    raise InputError(f"The file is bigger than {MAX_BYTES // 2**20} MB, the most Web Data downloads.")
                f.write(chunk)
        os.replace(path + ".part", path)
    except requests.RequestException as e:
        raise InputError(f"The download stopped part way: {type(e).__name__}. Try again.")
    finally:
        response.close()
        if os.path.exists(path + ".part"):
            os.remove(path + ".part")
    return path, True
