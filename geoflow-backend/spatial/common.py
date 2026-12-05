"""Context, the object every analysis node receives, and the error type nodes raise."""
from dataclasses import dataclass, field
import re
from datetime import date
from typing import Callable


class InputError(ValueError):
    """Something wrong with a node's inputs or settings. The message is shown to the user as it is,
    so it should say plainly what to change."""


# Result fields that point to a vector file, in the order they're checked.
VECTOR_KEYS = ("vectorPath", "layerGeojsonPath", "boundaryShpPath")
# Result fields that give an area as [south, north, west, east].
BOUNDS_KEYS = ("boundaryBounds", "vectorBounds", "rasterBounds", "satelliteBounds")


def fill_values(text, values):
    """Replaces {name} with that value (2 decimals, no trailing zeros). Unknown names stay as written."""
    def one(m):
        v = values.get(m.group(1))
        return m.group(0) if v is None else f"{round(float(v), 2):.2f}".rstrip("0").rstrip(".")
    return re.sub(r"\{(\w+)\}", one, str(text))


@dataclass
class Context:
    """Everything a node needs from the request: its settings and the results connected to it.

    node_type   for example "SlopeNode"
    params      the node's settings, as text straight from the form
    parents     the results of the connected nodes. One plugged into a named input has an
                "_input" key with that input's name.
    tag         a short id added to the names of files this node writes
    location    the place name, and place the full place picked in the Place node
    uploads     paths of files uploaded through this node
    safe_path   checks a path that came from the browser; returns None if it isn't allowed
    """
    node_type: str
    params: dict
    parents: list
    tag: str
    location: str | None
    place: dict | None
    uploads: list = field(default_factory=list)
    safe_path: Callable[[str | None], str | None] = lambda p: p

    # Inputs

    def inputs(self, handle=None):
        """The connected results plugged into a named input, or all of them if handle is None."""
        if handle is None:
            return list(self.parents)
        return [p for p in self.parents if p.get("_input") == handle]

    def values(self):
        """The named values of all connected results merged, later ones winning."""
        out = {}
        for p in self.parents:
            out.update(p.get("values") or {})
        return out

    def uploaded_files(self):
        """The files uploaded to this node, or, when none were sent this time (after the page is
        reloaded or a workflow imported), the ones it uploaded before."""
        import os
        if self.uploads:
            return list(self.uploads)
        folder = os.path.join("uploads", self.tag) if self.tag else None
        return [os.path.join(folder, f) for f in sorted(os.listdir(folder))] if folder and os.path.isdir(folder) else []

    def raster_input(self, handle=None, label="a raster"):
        """Reads the first raster connected (to `handle`, if given). Raises InputError if there isn't one."""
        from .raster_io import read_raster
        for parent in self.inputs(handle):
            path = self.safe_path(parent.get("rasterPath"))
            if path:
                return read_raster(path)
        where = f" to the {handle} input" if handle else ""
        raise InputError(f"Connect {label}{where}, for example Satellite and Elevation Data, Upload File "
                         "or another raster node.")

    def vector_input(self, handle=None, label="vector data"):
        """Reads the first set of shapes connected (to `handle`, if given). Raises InputError if there isn't one."""
        from .vector_io import read_vector
        for parent in self.inputs(handle):
            for key in VECTOR_KEYS:
                path = self.safe_path(parent.get(key))
                if path:
                    return read_vector(path)
        where = f" to the {handle} input" if handle else ""
        raise InputError(f"Connect {label}{where}, for example Outline, Map Features, Upload File "
                         "or another shape node.")

    def area_bounds(self):
        """The area to work on, as [south, north, west, east].

        Taken from the first connected result that has an extent. If none do, the box of the
        place picked in the Place node is used. Returns None if there's nothing to go on.
        """
        for parent in self.parents:
            for key in BOUNDS_KEYS:
                bounds = parent.get(key)
                if isinstance(bounds, list) and len(bounds) == 4:
                    return [float(v) for v in bounds]
        if self.place and self.place.get("bbox"):
            return self.place["bbox"]
        return None

    # Settings. They all arrive as text from the form, so these read them as the right type
    # and fall back to the default when a setting is missing or doesn't make sense.

    def text(self, key, default=""):
        """A text setting, trimmed."""
        value = self.params.get(key)
        return str(value).strip() if value not in (None, "") else default

    def number(self, key, default, lo=None, hi=None):
        """A number setting, kept between lo and hi."""
        try:
            value = float(self.params.get(key))
        except (TypeError, ValueError):
            return default
        if value != value:  # "not a number" is the only value that isn't equal to itself
            return default
        if lo is not None:
            value = max(lo, value)
        if hi is not None:
            value = min(hi, value)
        return value

    def choice(self, key, options, default):
        """A setting that must be one of `options`."""
        value = self.text(key, default)
        return value if value in options else default

    def flag(self, key, default=False):
        """An on or off setting."""
        value = self.params.get(key)
        if value in (None, ""):
            return default
        return str(value).strip().lower() in ("1", "true", "yes", "on")

    def date(self, key, default):
        """A date setting written as YYYY-MM-DD."""
        value = self.text(key)
        try:
            return date.fromisoformat(value) if value else default
        except ValueError:
            raise InputError(f"'{value}' is not a valid date (use YYYY-MM-DD).")


def read_table(path, parent):
    """A table another node passed on. A CSV keeps no types, so the columns that node marked as
    dates (its dateFormats) are read back as dates."""
    import pandas as pd
    df = pd.read_csv(path)
    for column in parent.get("dateFormats") or {}:
        if column in df:
            df[column] = pd.to_datetime(df[column], errors="coerce")
    return df


def date_operands(series, raw):
    """A date column and a typed date, ready to compare. A date written without a time compares
    whole days, so "= 2026-12-05" is any time that day and "> 2026-12-05" starts the next day."""
    import pandas as pd
    text = str(raw).strip()
    try:
        value = pd.Timestamp(text)
    except (ValueError, TypeError):
        value = pd.NaT
    if pd.isna(value):
        raise InputError(f"'{text}' isn't a date. Write it like 2026-12-05, or 2026-12-05 14:30 with a time.")
    tz = getattr(series.dt, "tz", None)
    if tz is not None and value.tzinfo is None:
        value = value.tz_localize(tz)
    if ":" not in text:
        return series.dt.normalize(), value.normalize()
    return series, value
