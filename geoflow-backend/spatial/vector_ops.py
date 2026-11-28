"""Tools for shapes: buffer, spatial filter (including clip and erase) and dissolve.

Each function takes and returns a GeoDataFrame. Distances and areas are worked out in metres,
in the local UTM zone, and results are returned in latitude and longitude.
"""
import geopandas as gpd
import shapely
from shapely.ops import unary_union

from .common import InputError

# How Cut with Outline treats shapes, by which side it keeps and what happens to shapes
# crossing the outline: cut at it, kept whole, or left out.
FILTER_MODES = {
    "clip": "Cut features to the mask outline",
    "intersects": "Keep features that touch the mask",
    "within": "Keep features completely inside the mask",
    "erase": "Remove the masked area from features",
    "notwithin": "Keep features that reach outside the mask",
    "outside": "Keep features that don't touch the mask",
}


def _local_utm(gdf):
    """A coordinate system in metres that suits where the data is (its UTM zone), for distances."""
    try:
        return gdf.estimate_utm_crs()
    except Exception:
        return "EPSG:3857"


def buffer(gdf, distance_m, dissolve=False):
    """The area within distance_m metres of each feature. A negative distance shrinks shapes.

    With dissolve, overlapping buffers are merged into one shape.
    """
    if distance_m == 0:
        raise InputError("Buffer distance can't be 0.")
    metric = gdf.to_crs(_local_utm(gdf))
    buffered = metric.copy()
    buffered["geometry"] = metric.geometry.buffer(distance_m, resolution=16)
    buffered = buffered[~buffered.geometry.is_empty]
    if dissolve:
        buffered = gpd.GeoDataFrame({"distance_m": [distance_m]}, geometry=[unary_union(buffered.geometry)],
                                    crs=buffered.crs)
    else:
        buffered["distance_m"] = distance_m
    return buffered.to_crs(epsg=4326)


def _geometry_kind(geom):
    """Whether a shape is a "Polygon", "Line" or "Point" (a MultiLineString counts as a Line)."""
    return next((kind for kind in ("Polygon", "Line", "Point") if kind in geom.geom_type), None)


def _parts_of_kind(geom, kind):
    """The parts of a cut shape that are still the original kind, as one shape, or None.

    Cutting can leave stray bits of a lower kind, like a single point where a road only
    touches the outline. Those are dropped, so a road stays a line and a building an area.
    """
    parts = [part for part in shapely.get_parts(geom) if kind in part.geom_type]
    if not parts:
        return None
    if len(parts) == 1:
        return parts[0]
    return {"Polygon": shapely.multipolygons, "Line": shapely.multilinestrings, "Point": shapely.multipoints}[kind](parts)


def _clip_keeping_features(data, mask_shape):
    """Cuts features at the mask, keeping one row for each feature that's still inside.

    A river weaving in and out of an outline becomes one feature in several pieces, not a
    new row per piece, so feature counts stay meaningful and attributes aren't repeated.
    """
    data = data.reset_index(drop=True)
    kinds = data.geometry.map(_geometry_kind)
    result = gpd.clip(data, mask_shape).copy()
    cut = [_parts_of_kind(geom, kinds[i]) for i, geom in zip(result.index, result.geometry)]
    result = result.set_geometry(gpd.GeoSeries(cut, index=result.index, crs=result.crs))
    return result[result.geometry.notna() & ~result.geometry.is_empty]


def spatial_filter(data, mask, mode):
    """Keeps, cuts or removes features of `data` depending on where they are compared with `mask`.

    The modes are listed in FILTER_MODES.
    """
    mask = mask.to_crs(data.crs)
    mask_shape = unary_union(mask.geometry.make_valid())
    if mask_shape.is_empty:
        raise InputError("The mask has no geometry.")
    geoms = data.geometry.make_valid()
    if mode == "intersects":
        result = data[geoms.intersects(mask_shape)]
    elif mode == "within":
        result = data[geoms.within(mask_shape)]
    elif mode == "outside":
        result = data[~geoms.intersects(mask_shape)]
    elif mode == "notwithin":
        result = data[~geoms.within(mask_shape)]
    elif mode == "clip":
        result = _clip_keeping_features(data.set_geometry(geoms), mask_shape)
    elif mode == "erase":
        result = data.set_geometry(geoms.difference(mask_shape))
        result = result[~result.geometry.is_empty]
    else:
        raise InputError(f"Unknown filter mode '{mode}'.")
    return result


def dissolve(gdf, field=""):
    """Merges shapes together: into one shape, or one per value of `field` (for example districts
    into regions). Shapes get an area_km2 column."""
    if field:
        if field not in gdf.columns:
            columns = ", ".join(c for c in gdf.columns if c != gdf.geometry.name)
            raise InputError(f"No attribute named '{field}'. Available: {columns or 'none'}")
        result = gdf[[field, gdf.geometry.name]].dissolve(by=field, as_index=False)
    else:
        result = gpd.GeoDataFrame(geometry=[unary_union(gdf.geometry.make_valid())], crs=gdf.crs)
    if result.geometry.geom_type.str.contains("Polygon").all():
        result["area_km2"] = result.to_crs(_local_utm(result)).geometry.area / 1e6
    return result
