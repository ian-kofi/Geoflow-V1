"""One function for each analysis node. HANDLERS at the bottom maps node types to them.

Each function gets a Context with the node's settings and the results connected to it, and
returns a dictionary of results. Raster results include `rasterPath` and vector results
`vectorPath`. Both include `outputImage`, the preview picture shown on the node and the map.
Most functions are short: they read their inputs and settings, call the tool that does the
work (in terrain.py, raster_ops.py and so on) and choose how the result should be coloured.
"""
import math
import os
from datetime import date, timedelta

import numpy as np
import pandas as pd
import pyproj
from matplotlib import colormaps
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.transform import from_origin
from rasterio.crs import CRS
from rasterio.errors import CRSError
from rasterio.warp import calculate_default_transform, reproject, transform_bounds
from scipy import ndimage

from . import hydrology, raster_ops, stac, terrain, vector_ops, webdata
from .common import VECTOR_KEYS, Context, InputError
from .raster_io import (MAX_PIXELS, Raster, align_to, category_colors, pixel_size_m, preview_like, raster_result,
                        read_raster, resolution_label)
from .charts import chart
from .datasteps import data_steps
from .filters import filter_rows
from .joins import join
from .variables import TABLE_EXTENSIONS, load_table, variable
from .vector_io import VECTOR_DIR, read_vector, vector_result
from plotting import LAYER_COLORS

RASTER_EXTENSIONS = (".tif", ".tiff", ".img", ".vrt", ".jp2")
VECTOR_EXTENSIONS = (".geojson", ".json", ".gpkg", ".kml", ".shp", ".fgb", ".zip")


# Loading data

# The node's "What to measure" choices for satellite photos: the photo's own bands, surface
# temperature (Landsat only, because Sentinel-2 has no thermal band), or a spectral index.
SATELLITE_MEASURES = ("bands", "temperature", *raster_ops.SPECTRAL_INDICES)


def stac_search(ctx: Context):
    """Satellite and Elevation Data: satellite photos, a measurement worked out from them (such
    as NDVI or surface temperature), surface or ground height, or water history for the area."""
    bounds = ctx.area_bounds()
    if not bounds:
        raise InputError("Satellite and Elevation Data needs an area. Connect a Place or an Outline.")
    collection = ctx.choice("collection", stac.COLLECTIONS, "sentinel-2-l2a")
    end = ctx.date("endDate", date.today())
    start = ctx.date("startDate", end - timedelta(days=90))
    if start > end:
        raise InputError("The start date is after the end date.")
    # With an outline connected, cloud gaps only need filling inside it, not over the neighbours.
    area = None
    try:
        outline = ctx.vector_input()
        polygons = outline[outline.geometry.geom_type.str.contains("Polygon")]
        if not polygons.empty:
            area = polygons.geometry.union_all().simplify(0.005)
    except InputError:
        pass

    measure = ctx.choice("measure", SATELLITE_MEASURES, "bands") if stac.COLLECTIONS[collection]["optical"] else "bands"
    if measure == "temperature" and collection != "landsat-c2-l2":
        raise InputError("Surface temperature needs a thermal band, which only Landsat has. "
                         "Set What to get to Landsat.")
    if measure == "temperature":
        bands = ["lwir11"]
    elif measure != "bands":
        bands = raster_ops.SPECTRAL_INDICES[measure]["bands"]
    else:
        bands = None

    raster, details, optical = stac.load(collection, bounds, start, end, ctx.number("maxCloud", 20, 0, 100), area, bands)
    if measure == "temperature":
        raster = raster.with_data(raster.band("lwir11")[None], ["surface_temperature"])
        preview = {"mode": "continuous", "cmap": "RdYlBu_r", "unit": "°C", "label": "Surface temperature"}
        details["Measure"] = "Surface temperature of the ground, not the air"
    elif measure != "bands":
        spec = raster_ops.SPECTRAL_INDICES[measure]
        raster = raster_ops.spectral_index(raster, measure)
        vmin, vmax = spec["range"]
        preview = {"mode": "continuous", "cmap": spec["cmap"], "vmin": vmin, "vmax": vmax, "label": spec["label"]}
        details["Measure"] = f"{spec['label']} ({spec['about']})"
    elif optical:
        preview = {"mode": "rgb", "label": "True colour (red, green, blue)"}
    elif collection == "jrc-gsw":
        preview = {"mode": "continuous", "cmap": "Blues", "vmin": 0, "vmax": 100, "unit": "%",
                   "label": "Time underwater, 1984 to 2021"}
    else:
        preview = {"mode": "continuous", "cmap": "terrain", "unit": "m",
                   "label": "Ground height (bare earth)" if collection == "3dep-seamless" else "Surface height"}
    short = collection.split("-")[0]
    return raster_result(raster, f"stac_{short}", ctx.tag, preview, details)


def local_file(ctx: Context):
    """Upload File: loads a raster (GeoTIFF and similar), a vector file (GeoJSON, shapefile and so
    on) or a table (CSV or Excel)."""
    paths = ctx.uploaded_files()
    if not paths:
        raise InputError("Choose a GeoTIFF, GeoJSON, GeoPackage, KML, zipped shapefile, CSV or Excel file to load.")
    return _load_files(paths, ctx.tag, "local")


def web_data(ctx: Context):
    """Web Data: the same kinds of file as Upload File, from a link. Downloaded once and kept."""
    url = ctx.text("url")
    if not url:
        raise InputError("Paste a link to a GeoJSON, CSV, GeoTIFF, GeoPackage, KML or zipped shapefile.")
    path, fresh = webdata.download(url, ctx.text("refreshKey"))
    result = _load_files([path], ctx.tag, "web")
    kind = ("pd.read_csv" if path.lower().endswith((".csv", ".tsv")) else "pd.read_excel" if path.lower().endswith((".xlsx", ".xls"))
            else "rasterio.open" if path.lower().endswith(RASTER_EXTENSIONS) else "gpd.read_file")
    result["details"] = {**result.get("details", {}), "Link": url, "Code": f"df = {kind}('{url}')",
                         "Downloaded": "Just now" if fresh else "Earlier, the kept copy was used. Download again fetches it afresh."}
    return result


def _load_files(paths, tag, name):
    """Loads a raster, vector file or table from files already on this computer."""
    lower = {p: p.lower() for p in paths}
    table_path = next((p for p in paths if lower[p].endswith(TABLE_EXTENSIONS)), None)
    if table_path:
        return load_table(table_path, tag)   # a table: rows and columns, for a Dataset or a Chart
    raster_path = next((p for p in paths if lower[p].endswith(RASTER_EXTENSIONS)), None)
    if raster_path:
        raster = read_raster(raster_path)
        bands = raster.data.shape[0]
        rgb = bands >= 3 and all(raster.band_index(b) is not None for b in ("red", "green", "blue"))
        preview = ({"mode": "rgb", "label": "Bands red, green, blue"} if rgb or bands >= 3 else
                   {"mode": "continuous", "cmap": "viridis", "label": str(raster.names[0])})
        return raster_result(raster, name, tag, preview, {"File": os.path.basename(raster_path)})

    vector_path = (next((p for p in paths if lower[p].endswith(".shp")), None)
                   or next((p for p in paths if lower[p].endswith(VECTOR_EXTENSIONS)), None))
    if not vector_path:
        names = ", ".join(os.path.basename(p) for p in paths)
        raise InputError(f"Unsupported file type ({names}). Use GeoTIFF, GeoJSON, GeoPackage, KML, a shapefile, CSV or Excel.")
    source = f"zip://{os.path.abspath(vector_path)}" if lower[vector_path].endswith(".zip") else vector_path
    return vector_result(read_vector(source), name, tag, details={"File": os.path.basename(vector_path)})


# Terrain

def _z_factor(ctx):
    """The height exaggeration setting, a whole number from 1 up. 1 means no exaggeration."""
    return float(round(ctx.number("zFactor", 1, 1, 1000)))


def _dem(ctx):
    """The ground height raster connected to the node."""
    return ctx.raster_input(label="elevation data (Satellite and Elevation Data set to Surface height or Ground height)")


def slope(ctx: Context):
    """Steepness (Slope): how steep the ground is, in degrees or percent."""
    dem = _dem(ctx)
    units = ctx.choice("units", ("degrees", "percent"), "degrees")
    values = terrain.slope(dem, units, _z_factor(ctx))
    unit = "°" if units == "degrees" else "%"
    preview = {"mode": "continuous", "cmap": "YlOrRd", "vmin": 0, "unit": unit, "label": "Steepness"}
    return raster_result(dem.with_data(values[None], ["slope"]), "slope", ctx.tag, preview, {"Units": units})


def aspect(ctx: Context):
    """Slope Direction: which way each slope faces."""
    dem = _dem(ctx)
    # "twilight" is a circular colour scale, so 0° and 360° (both north) get the same colour
    preview = {"mode": "continuous", "cmap": "twilight", "vmin": 0, "vmax": 360, "unit": "°",
               "label": "Facing direction (0° = north, clockwise)"}
    return raster_result(dem.with_data(terrain.aspect(dem)[None], ["aspect"]), "aspect", ctx.tag, preview)


def ruggedness(ctx: Context):
    """Ruggedness: how rough the ground is."""
    dem = _dem(ctx)
    preview = {"mode": "continuous", "cmap": "magma", "vmin": 0, "unit": "m", "label": "Ruggedness"}
    return raster_result(dem.with_data(terrain.ruggedness(dem)[None], ["tri"]), "tri", ctx.tag, preview)


def hillshade(ctx: Context):
    """Hillshade: hills and valleys lit by a sun in the chosen position."""
    dem = _dem(ctx)
    values = terrain.hillshade(dem, ctx.number("azimuth", 315, 0, 360), ctx.number("altitude", 45, 0, 90),
                               _z_factor(ctx))
    preview = {"mode": "continuous", "cmap": "gray", "vmin": 0, "vmax": 255, "label": "Hillshade"}
    return raster_result(dem.with_data(values[None], ["hillshade"]), "hillshade", ctx.tag, preview)


def _upstream_cmap(parents, default):
    """The colour scale of the most recently connected result that has one, or `default`.

    This is how a Colour Map placed before Contour Lines (or before Cut with Outline) carries
    its colours through to the lines. If several inputs have a colour scale, the newest
    connection wins, so adding a Colour Map changes the colours even if the elevation data is
    still connected directly as well.
    """
    for parent in reversed(parents):
        legend = parent.get("legend") or {}
        if legend.get("type") == "continuous" and legend.get("cmap") in colormaps:
            return legend["cmap"]
    return default


def contours(ctx: Context):
    """Contour Lines: lines of equal height, every so many metres.

    The lines are coloured with the same colour scale as the connected ground height, so
    putting a Colour Map before this node changes their colours too.
    """
    dem = _dem(ctx)
    interval = ctx.number("interval", 50, 0.01, 1e6)
    lines = terrain.contours(dem, interval)
    cmap = _upstream_cmap(ctx.inputs(), "terrain")
    return vector_result(lines, "contours", ctx.tag, column="elevation", cmap=cmap, legend_label="Height (m)",
                         details={"Interval": f"{interval:g} m", "Levels": str(lines['elevation'].nunique())})


# Areas with less height difference than this (from their lowest 5% to highest 5%) count as
# flat. For comparison: York 23 m, Hull 9 m, Lagos 22 m, against Accra 71 m and Akosombo 270 m.
LOWLAND_RELIEF_M = 40


def height_above_river(ctx: Context):
    """Height Above River (HAND): how many metres each place sits above the river it drains into.

    This is the main terrain input to the flood risk map. Rivers come from the terrain itself,
    plus any rivers connected to the Rivers input (see hydrology.height_above_drainage).
    """
    # Workflows saved before the Rivers input existed connect the ground height without naming
    # the input, so anything not plugged into "rivers" is treated as the ground height.
    dem_parents = [p for p in ctx.parents if p.get("_input") != "rivers"]
    dem = Context(ctx.node_type, ctx.params, dem_parents, ctx.tag, ctx.location, ctx.place,
                  safe_path=ctx.safe_path).raster_input(
        label="elevation data (Satellite and Elevation Data set to Surface height or Ground height)")
    if dem.crs.is_geographic:
        raise InputError("Height Above River needs ground height in metres, for example from "
                         "Satellite and Elevation Data.")
    dx, dy = pixel_size_m(dem)
    min_area = ctx.number("minArea", 1.0, 0.05, 10_000)
    rivers = _river_mask(ctx, dem) if ctx.inputs("rivers") else None
    # On flat land, streams traced from 30 m height data follow hedges, buildings and trees
    # rather than real channels. So when a river map is connected and the land is flat, only
    # the mapped rivers are used (unless the user says otherwise).
    z = dem.data[0]
    relief = float(np.nanpercentile(z, 95) - np.nanpercentile(z, 5)) if np.isfinite(z).any() else 0.0
    mode = ctx.choice("terrainStreams", ("auto", "yes", "no"), "auto")
    derive = mode == "yes" or (mode == "auto" and (rivers is None or relief >= LOWLAND_RELIEF_M))
    hand, streams, details = hydrology.height_above_drainage(z, dx, dy, min_area, rivers, derive)
    if mode == "auto" and rivers is not None and not derive:
        details["Streams from terrain"] = (f"Not used, because the area is flat ({relief:.0f} m from low to high), "
                                           "so only the mapped rivers count")
    preview = {"mode": "continuous", "cmap": "YlGnBu_r", "vmin": 0, "vmax": 30, "unit": "m",
               "label": "Height above nearest river"}
    output = raster_result(dem.with_data(hand[None], ["hand"]), "hand", ctx.tag, preview, details)
    output["details"]["How to read"] = ("0 to 5 m floods first, 5 to 15 m floods now and then, "
                                        "above 15 m rarely floods")
    return output


def _river_mask(ctx, dem):
    """The rivers connected to the Rivers input, as True and False cells on the ground height grid.

    The input can be lines or shapes (like Map Features set to Main rivers and canals) or a
    raster where any value above 0 counts as water.
    """
    for parent in ctx.inputs("rivers"):
        path = ctx.safe_path(parent.get("rasterPath"))
        if path:
            water = align_to(read_raster(path), dem, Resampling.nearest).data[0]
            return np.nan_to_num(water, nan=0) > 0
    features = ctx.vector_input("rivers", label="river lines")
    features = features[features.geometry.notna() & ~features.geometry.is_empty]
    if features.empty:
        return np.zeros(dem.data.shape[1:], dtype=bool)
    shapes = ((geom, 1) for geom in features.to_crs(dem.crs).geometry)
    return rasterize(shapes, out_shape=dem.data.shape[1:], transform=dem.transform, fill=0, dtype="uint8",
                     all_touched=True).astype(bool)


# Raster tools

def raster_calculator(ctx: Context):
    """Raster Calculator: a formula applied cell by cell to up to four rasters."""
    inputs = {}
    for key in ("A", "B", "C", "D"):
        if ctx.inputs(key):
            inputs[key] = ctx.raster_input(key)
    expression = ctx.text("expression", "A")
    result = raster_ops.raster_calculator(inputs, expression)
    preview = {"mode": "continuous", "cmap": "viridis", "label": expression}
    return raster_result(result, "calc", ctx.tag, preview, {"Expression": expression})


def spectral_index(ctx: Context):
    """Vegetation and Water Index: NDVI and similar measures worked out from a satellite photo's bands."""
    raster = ctx.raster_input(label="a satellite photo with several bands (Satellite and Elevation Data "
                                    "set to Sentinel-2)")
    key = ctx.choice("index", raster_ops.SPECTRAL_INDICES, "ndvi")
    spec = raster_ops.SPECTRAL_INDICES[key]
    result = raster_ops.spectral_index(raster, key)
    vmin, vmax = spec["range"]
    preview = {"mode": "continuous", "cmap": spec["cmap"], "vmin": vmin, "vmax": vmax, "label": spec["label"]}
    return raster_result(result, key, ctx.tag, preview, {"Index": f"{spec['label']} ({spec['about']})"})


def reclassify(ctx: Context):
    """Group into Classes: turns values into a few named groups, such as Low, Moderate and High."""
    raster = ctx.raster_input()
    method = ctx.choice("method", ("manual", "equal", "quantile"), "manual")
    # Name the legend after what was measured, like "Steepness, grouped", with ranges in its units.
    source = next((p for p in ctx.inputs() if p.get("rasterPath")), {})
    upstream = source.get("legend") or {}
    unit = upstream.get("unit", "") if upstream.get("type") == "continuous" else ""
    unit = unit if unit in ("°", "%") else f" {unit}" if unit else ""
    # Drop anything in brackets, so "Flood susceptibility (0 = low, 1 = high)" becomes "Flood susceptibility"
    measured = (upstream.get("label") or str(raster.names[0])).split(" (")[0]
    classes, categories = raster_ops.reclassify(raster, method, ctx.text("breaks"), ctx.number("classes", 3, 2, 12),
                                                ctx.text("labels"), unit)
    preview = {"mode": "categorical", "categories": categories, "label": f"{measured}, grouped"}
    return raster_result(classes, "reclass", ctx.tag, preview, {"Method": method}, dtype="uint8")


def clip_raster(ctx: Context):
    """Cut with Outline: keeps only the part of whatever is connected that's inside an outline,
    or with keep set to outside, only the part outside it.

    Works on rasters and on vector data. Lines and shapes that cross the outline are cut at it.
    """
    if not ctx.inputs("mask"):
        raise InputError("Connect an Outline node to the Mask input, so there's an area to cut to.")
    if not any(ctx.safe_path(p.get("rasterPath")) for p in ctx.inputs("raster")):
        return _cut_vector(ctx)
    raster = ctx.raster_input("raster")
    mask = ctx.vector_input("mask", label="an outline (for example an Outline node)")
    inside = _keep_inside(ctx)
    clipped = raster_ops.clip_raster(raster, mask, ctx.flag("crop", True), keep_inside=inside)
    # Keep the input's colours: NDVI stays red to green, ground height keeps its terrain
    # colours and photos stay as photos.
    source = next((p for p in ctx.inputs("raster") if p.get("rasterPath")), {})
    dtype = "uint8" if (source.get("legend") or {}).get("type") == "categorical" else "float32"
    return raster_result(clipped, "clip", ctx.tag, preview_like(source.get("legend"), clipped), dtype=dtype,
                         details={"Kept": "inside the outline" if inside else "outside the outline"})


# The spatial_filter mode for each choice of side (True is inside) and crossing shapes
CUT_MODES = {
    (True, "cut"): "clip", (True, "whole"): "intersects", (True, "drop"): "within",
    (False, "cut"): "erase", (False, "whole"): "notwithin", (False, "drop"): "outside",
}

CROSSING_WORDS = {"cut": ", cut at it", "whole": ", crossing shapes kept whole", "drop": ", crossing shapes left out"}


def _keep_inside(ctx):
    """Whether Cut with Outline keeps what's inside the outline (the default) or what's outside."""
    return ctx.choice("keep", ("inside", "outside"), "inside") == "inside"


def _cut_vector(ctx):
    """The vector side of Cut with Outline: lines, points or shapes cut at the outline."""
    if not ctx.inputs("raster"):
        raise InputError("Connect what you want to cut to the Data input: a raster, or vector data such as "
                         "Map Features.")
    data = ctx.vector_input("raster", label="a raster or vector data")
    mask = ctx.vector_input("mask", label="an outline (for example an Outline node)")
    mask = mask[mask.geometry.geom_type.str.contains("Polygon")]
    if mask.empty:
        raise InputError("The Mask input needs an area to cut to, for example an Outline node.")
    inside = _keep_inside(ctx)
    crossing = ctx.choice("crossing", ("cut", "whole", "drop"), "cut")
    mode = CUT_MODES[(inside, crossing)]
    result = vector_ops.spatial_filter(data, mask, mode)
    if result.empty:
        raise InputError(f"Nothing connected to Data is {'inside' if inside else 'outside'} the outline.")

    source = next(p for p in ctx.inputs("raster") if any(ctx.safe_path(p.get(key)) for key in VECTOR_KEYS))
    # Keep the input's look: contour lines keep their height colours and roads stay yellow.
    legend = source.get("legend") or {}
    column = legend.get("column") or ("elevation" if "elevation" in result.columns else None)
    if column not in result.columns:
        column = None
    layer_type = source.get("layerType")
    output = vector_result(result, "clip", ctx.tag, outline=mask, column=column,
                           cmap=_upstream_cmap([source], "terrain" if column == "elevation" else "viridis"),
                           legend_label=legend.get("label") or ("Height (m)" if column == "elevation" else None),
                           color=LAYER_COLORS.get(layer_type),
                           details={"Features before": f"{len(data):,}",
                                    "Kept": f"{'inside' if inside else 'outside'} the outline"
                                            + CROSSING_WORDS[crossing]})
    if layer_type:
        # Still map features, so Combine Layers draws them on top in their own colour rather
        # than treating cut buildings as the outline.
        output.update(layerGeojsonPath=output["vectorPath"], layerType=layer_type)
        output.pop("boundaryShpPath", None)
        output.pop("boundaryBounds", None)
    return output


def zonal_statistics(ctx: Context):
    """Average per Area: a summary of a raster's values inside each area, as a map and a CSV table."""
    raster = ctx.raster_input("raster")
    zones = ctx.vector_input("zones", label="areas (for example an Outline split into regions or districts)")
    band = int(ctx.number("band", 1, 1, 999)) - 1
    stat = ctx.choice("stat", ("mean", "min", "max", "std", "sum", "count"), "mean")
    result, csv_path = raster_ops.zonal_statistics(raster, zones, band, ctx.tag)
    output = vector_result(result, "zonal", ctx.tag, column=stat, cmap="viridis",
                           legend_label=f"{stat} of {raster.names[band]}",
                           details={"Band": str(raster.names[band]), "Zones": f"{len(result):,}"})
    output["tablePath"] = csv_path
    return output


# Ways of working out new cell values when the cell size changes, named like the options in
# ArcGIS's Resample tool where there is one.
RESAMPLE_METHODS = {
    "nearest": ("Nearest", Resampling.nearest),
    "bilinear": ("Bilinear", Resampling.bilinear),
    "cubic": ("Cubic convolution", Resampling.cubic),
    "lanczos": ("Lanczos", Resampling.lanczos),
    "average": ("Average", Resampling.average),
    "mode": ("Majority", Resampling.mode),
}
MAX_CATEGORIES = 60   # most different text values Feature to Raster will give their own class


def _cell_size(ctx):
    """The new cell size in metres. Older saved workflows only had a "factor" setting, so the
    default is 10 m."""
    return ctx.number("cellSize", 10.0, 0.1, 100_000)


def resample(ctx: Context):
    """Change Resolution: gives a raster smaller or bigger cells (like ArcGIS's Resample), or
    turns shapes into a raster with the chosen cell size (like ArcGIS's Feature to Raster)."""
    cell = _cell_size(ctx)
    source = next((p for p in ctx.inputs() if ctx.safe_path(p.get("rasterPath"))), None)
    if source is None:
        return _features_to_raster(ctx, cell)

    raster = read_raster(ctx.safe_path(source["rasterPath"]))
    legend = source.get("legend") or {}
    categorical = legend.get("type") == "categorical"
    method = ctx.choice("method", RESAMPLE_METHODS, "cubic")
    if categorical and method not in ("nearest", "mode"):
        method = "nearest"   # blending class numbers would invent classes that don't exist
    method_label, resampling = RESAMPLE_METHODS[method]

    # The cell size is given in metres, but rasters in latitude and longitude measure in degrees.
    new_res = cell / 111_320 if raster.crs.is_geographic else cell / (raster.crs.linear_units_factor[1] or 1)
    west, south, east, north = raster.bounds()
    new_w, new_h = max(1, math.ceil((east - west) / new_res)), max(1, math.ceil((north - south) / new_res))
    if new_w * new_h * raster.data.shape[0] > MAX_PIXELS:
        raise InputError(f"A {cell:g} m cell size would make {new_w:,} × {new_h:,} px × {raster.data.shape[0]} band(s), "
                         "which is too large. Use a bigger cell size or cut the raster to a smaller outline first.")
    transform = from_origin(west, north, new_res, new_res)
    out = np.full((raster.data.shape[0], new_h, new_w), np.nan, dtype=np.float32)
    for i in range(raster.data.shape[0]):
        reproject(source=raster.data[i], destination=out[i], src_transform=raster.transform, src_crs=raster.crs,
                  dst_transform=transform, dst_crs=raster.crs, src_nodata=np.nan, dst_nodata=np.nan,
                  resampling=resampling)
    result = Raster(out, raster.crs, transform, raster.names)

    old_res = abs(raster.transform.a) * (111_320 if raster.crs.is_geographic else 1)
    details = {"Cell size": f"{resolution_label(raster)} to {resolution_label(result)}", "Technique": method_label}
    if cell < old_res * 0.95:
        details["Note"] = ("Smaller cells are blended from the original ones. The result looks smoother, "
                           "but it can't add detail the original data doesn't have")
    return raster_result(result, "resample", ctx.tag, preview_like(legend, result), details,
                         dtype="uint8" if categorical else "float32")


# Change Coordinate System's choices: the local UTM zone, latitude and longitude, Web Mercator,
# or any EPSG code typed in
CRS_TARGETS = ("utm", "EPSG:4326", "EPSG:3857", "custom")


def _target_crs(ctx, lon, lat):
    """The coordinate system to convert to. The UTM zone is the one the data's centre is in."""
    choice = ctx.choice("targetCrs", CRS_TARGETS, "utm")
    if choice == "utm":
        zone = min(60, int((lon + 180) // 6) + 1)
        return CRS.from_epsg((32600 if lat >= 0 else 32700) + zone)
    if choice == "custom":
        code = ctx.text("epsg")
        if not code:
            raise InputError("Type the EPSG code to convert to, for example 32630 for UTM zone 30N.")
        try:
            return CRS.from_user_input(code if ":" in code else f"EPSG:{code}")
        except CRSError:
            raise InputError(f"'{code}' isn't a coordinate system GeoFlow knows. Use an EPSG code, "
                             "for example 32630 for UTM zone 30N or 27700 for the British National Grid.") from None
    return CRS.from_user_input(choice)


def _crs_name(crs):
    """A coordinate system written for people, like "WGS 84 / UTM zone 30N (EPSG:32630)"."""
    crs = pyproj.CRS.from_user_input(crs)
    code = crs.to_epsg()
    return f"{crs.name} (EPSG:{code})" if code else crs.name


def change_crs(ctx: Context):
    """Change Coordinate System: converts a raster or vector data to another coordinate system
    (like ArcGIS's Project Raster and Project)."""
    source = next((p for p in ctx.inputs() if ctx.safe_path(p.get("rasterPath"))), None)
    if source is None:
        return _change_crs_vector(ctx)

    raster = read_raster(ctx.safe_path(source["rasterPath"]))
    west, south, east, north = transform_bounds(raster.crs, "EPSG:4326", *raster.bounds())
    dst = _target_crs(ctx, (west + east) / 2, (south + north) / 2)
    legend = source.get("legend") or {}
    categorical = legend.get("type") == "categorical"
    method = "nearest" if categorical else ctx.choice("method", RESAMPLE_METHODS, "bilinear")
    method_label, resampling = RESAMPLE_METHODS[method]
    rows, cols = raster.shape
    transform, width, height = calculate_default_transform(raster.crs, dst, cols, rows, *raster.bounds())
    if width * height * raster.data.shape[0] > MAX_PIXELS:
        raise InputError(f"In {_crs_name(dst)} the raster would be {width:,} × {height:,} px, which is too large. "
                         "Cut it to a smaller outline first.")
    out = np.full((raster.data.shape[0], height, width), np.nan, dtype=np.float32)
    for i in range(raster.data.shape[0]):
        reproject(source=raster.data[i], destination=out[i], src_transform=raster.transform, src_crs=raster.crs,
                  dst_transform=transform, dst_crs=dst, src_nodata=np.nan, dst_nodata=np.nan, resampling=resampling)
    result = Raster(out, dst, transform, raster.names)
    details = {"From": _crs_name(raster.crs), "To": _crs_name(dst), "Cell size": resolution_label(result),
               "Technique": method_label + (" (classes are never blended)" if categorical else "")}
    return raster_result(result, "crs", ctx.tag, preview_like(legend, result), details,
                         dtype="uint8" if categorical else "float32")


def _change_crs_vector(ctx):
    """The vector side: the shapes in the new coordinate system, as a GeoPackage to download.

    Between steps and on the map GeoFlow keeps shapes in latitude and longitude, as GeoJSON
    always is, so the converted copy is the download.
    """
    data = ctx.vector_input(label="a raster or vector data to convert")
    west, south, east, north = data.to_crs(epsg=4326).total_bounds
    dst = _target_crs(ctx, (west + east) / 2, (south + north) / 2)
    os.makedirs(VECTOR_DIR, exist_ok=True)
    export = os.path.join(VECTOR_DIR, f"crs_{ctx.tag}.gpkg")
    if os.path.exists(export):
        os.remove(export)
    data.to_crs(dst).to_file(export, driver="GPKG")
    source = next((p for p in ctx.inputs() if any(ctx.safe_path(p.get(k)) for k in VECTOR_KEYS)), {})
    legend = source.get("legend") or {}
    column = legend.get("column") if legend.get("column") in data.columns else None
    output = vector_result(data, "crs", ctx.tag, column=column, cmap=_upstream_cmap([source], "viridis"),
                           legend_label=legend.get("label"),
                           details={"From": _crs_name(data.crs), "To": _crs_name(dst),
                                    "Note": f"On the map and between steps GeoFlow keeps shapes in latitude and "
                                            f"longitude. Download the GeoPackage for the data in {_crs_name(dst)}."})
    output["exportPath"] = export
    return output


def _features_to_raster(ctx, cell):
    """Turns shapes into a raster grid with the chosen cell size, like ArcGIS's Feature to Raster.

    With no field chosen, cells inside a feature get 1. With a number field they get its value,
    and with a text field each different value gets its own class.
    """
    features = ctx.vector_input(label="a raster or vector features to convert")
    field = ctx.text("field")
    west, south, east, north = features.total_bounds
    pad = 0.01 * max(east - west, north - south, 1e-4)
    crs = stac._utm_crs((west + east) / 2, (south + north) / 2)
    minx, miny, maxx, maxy = transform_bounds("EPSG:4326", crs, west - pad, south - pad, east + pad, north + pad)
    width, height = math.ceil((maxx - minx) / cell), math.ceil((maxy - miny) / cell)
    if width * height > MAX_PIXELS:
        raise InputError(f"A {cell:g} m cell size would make {width:,} × {height:,} px, which is too large. "
                         "Use a bigger cell size.")
    transform = from_origin(minx, maxy, cell, cell)
    projected = features.to_crs(crs)

    categories = None
    if not field:
        values = np.ones(len(projected), dtype=np.float32)
        categories = [{"value": 1, "label": "Inside features", "color": "#2563eb"}]
    elif field not in projected.columns:
        columns = ", ".join(c for c in projected.columns if c != projected.geometry.name)
        raise InputError(f"No attribute named '{field}'. Available: {columns or 'none'}")
    else:
        numeric = pd.to_numeric(projected[field], errors="coerce")
        if numeric.notna().mean() >= 0.9:
            values = numeric.to_numpy(dtype=np.float32)
        else:
            # A text field: give each different value its own number, like ArcGIS's VALUE field.
            names = sorted(projected[field].dropna().astype(str).unique())
            if len(names) > MAX_CATEGORIES:
                raise InputError(f"'{field}' has {len(names)} different values. Up to {MAX_CATEGORIES} are supported.")
            codes = {name: i + 1 for i, name in enumerate(names)}
            values = projected[field].astype(str).map(codes).to_numpy(dtype=np.float32)
            colours = category_colors(len(names), "tab20")
            categories = [{"value": i + 1, "label": name, "color": colours[i]} for i, name in enumerate(names)]

    out = np.full((height, width), np.nan, dtype=np.float32)
    # Shapes fill the cells whose centre is inside them. Lines and points fill every cell they
    # touch, otherwise thin lines would vanish. Shapes are done second so they win where both overlap.
    for polygons_only in (False, True):
        pairs = [(geom, float(v)) for geom, v in zip(projected.geometry, values)
                 if geom is not None and not geom.is_empty and np.isfinite(v)
                 and ("Polygon" in geom.geom_type) == polygons_only]
        if pairs:
            burned = rasterize(pairs, out_shape=(height, width), transform=transform, fill=np.nan, dtype="float32",
                               all_touched=not polygons_only)
            out = np.where(np.isfinite(burned), burned, out)
    if not np.isfinite(out).any():
        raise InputError("No features were large enough to fill a cell. Try a smaller cell size.")

    result = Raster(out, crs, transform, [field or "value"])
    if categories:
        preview = {"mode": "categorical", "categories": categories, "label": field or "Features"}
    else:
        preview = {"mode": "continuous", "cmap": "viridis", "label": field}
    details = {"Converted": f"{len(projected):,} features to a raster", "Cell size": f"{cell:g} m",
               "Value": field or "1 inside features"}
    return raster_result(result, "rasterize", ctx.tag, preview, details,
                         dtype="uint8" if categories and len(categories) < 255 else "float32")


def weighted_overlay(ctx: Context):
    """Combine Factors: turns up to four rasters into one score from 0 (low) to 1 (high).

    For each connected input (A to D):
        weight  how much it counts compared with the others
        risk    "high" if higher values mean more risk, "low" if lower values do
        range   the values to scale between, like "0, 15". Below the first counts as 0 and
                above the second as 1 (the other way round when risk is "low"). Without a
                range, the input's own spread is used, ignoring its lowest and highest 2%.
    The score is the weighted average of the scaled inputs, worked out on input A's grid.
    """
    factors = []
    for key in ("A", "B", "C", "D"):
        if not ctx.inputs(key):
            continue
        weight = ctx.number(f"weight{key}", 1, 0, 1000)
        if weight == 0:
            continue
        factors.append((key, ctx.raster_input(key), weight, ctx.choice(f"risk{key}", ("high", "low"), "high"),
                        ctx.text(f"range{key}")))
    if not factors:
        raise InputError("Connect at least one raster to input A, and give it a weight above 0.")

    reference = factors[0][1]
    total = np.zeros(reference.shape, dtype=np.float64)
    weights = np.zeros(reference.shape, dtype=np.float64)
    summary = []
    for key, raster, weight, risk, value_range in factors:
        values = align_to(raster, reference).data[0]
        if value_range:
            try:
                low, high = sorted(float(v) for v in value_range.replace(";", ",").split(",")[:2])
            except ValueError:
                raise InputError(f"Range for {key} must be two numbers, for example 0, 15")
        else:
            finite = values[np.isfinite(values)]
            if finite.size == 0:
                raise InputError(f"Input {key} has no values where it overlaps input A.")
            low, high = (float(v) for v in np.percentile(finite, [2, 98]))
        score = np.clip((values - low) / ((high - low) or 1), 0, 1)
        if risk == "low":
            score = 1 - score
        present = np.isfinite(score)
        total += np.where(present, score * weight, 0)
        weights += np.where(present, weight, 0)
        direction = "lower means more risk" if risk == "low" else "higher means more risk"
        summary.append(f"{key} ({raster.names[0]}): weight {weight:g}, {direction}, scaled from {low:g} to {high:g}")

    with np.errstate(invalid="ignore", divide="ignore"):
        combined = np.where(weights > 0, total / weights, np.nan)
    combined[~np.isfinite(reference.data[0])] = np.nan     # only where input A has data
    name = ctx.text("resultName", "Combined score")
    preview = {"mode": "continuous", "cmap": "YlOrRd", "vmin": 0, "vmax": 1, "label": f"{name} (0 = low, 1 = high)"}
    details = {f"Factor {i + 1}": text for i, text in enumerate(summary)}
    return raster_result(reference.with_data(combined[None].astype(np.float32), ["score"]), "overlay", ctx.tag,
                         preview, details)


# Styling

def colour_map(ctx: Context):
    """Colour Map: changes how a result is coloured. The data itself isn't changed or copied."""
    source = next((p for p in ctx.inputs() if ctx.safe_path(p.get("rasterPath"))), None)
    if not source:
        raise InputError("Connect a raster result to restyle it, for example ground height, Steepness or NDVI.")
    path = ctx.safe_path(source["rasterPath"])
    raster = read_raster(path)

    cmap = ctx.text("colormap", "viridis")
    if cmap not in colormaps:
        raise InputError(f"Unknown colour map '{cmap}'.")
    if ctx.flag("reverse"):
        cmap = cmap[:-2] if cmap.endswith("_r") else f"{cmap}_r"
    band = int(ctx.number("band", 1, 1, raster.data.shape[0])) - 1
    values = raster.data[band]
    upstream = source.get("legend") or {}
    same_band = band == 0
    shade = terrain.hillshade(raster.with_data(values[None], ["z"])) if ctx.flag("hillshade") else None
    details = {"Colour map": cmap, "Band": str(raster.names[band])}

    if upstream.get("type") == "categorical" and same_band:
        # A raster of classes: keep the classes and give them colours from the chosen scale.
        classes = upstream["classes"]
        colours = category_colors(len(classes), cmap)
        preview = {"mode": "categorical", "label": upstream.get("label", ""), "shade": shade,
                   "categories": [{**c, "color": colour} for c, colour in zip(classes, colours)]}
    else:
        stretch = ctx.choice("stretch", ("auto", "minmax", "custom"), "auto")
        vmin = vmax = None
        if stretch == "minmax":
            finite = values[np.isfinite(values)]
            vmin, vmax = (float(finite.min()), float(finite.max())) if finite.size else (None, None)
        elif stretch == "custom":
            vmin, vmax = ctx.number("min", None), ctx.number("max", None)
            if vmin is None or vmax is None or vmax <= vmin:
                raise InputError("For a custom range, enter a Min and a Max (Max must be larger).")
        details["Range"] = (f"{vmin:g} to {vmax:g}" if stretch == "custom" else
                            "lowest to highest value" if stretch == "minmax" else
                            "2nd to 98th percentile")
        continuous = upstream.get("type") == "continuous" and same_band
        preview = {"mode": "continuous", "cmap": cmap, "vmin": vmin, "vmax": vmax, "band": band, "shade": shade,
                   "unit": upstream.get("unit", "") if continuous else "",
                   "label": upstream.get("label", "") if continuous else str(raster.names[band])}
    return raster_result(raster, "style", ctx.tag, preview, details, existing_path=path)


# Shape tools

def buffer(ctx: Context):
    """Zone Around (Buffer): the area within a set distance of each feature."""
    data = ctx.vector_input()
    distance = ctx.number("distance", 1000, -1e6, 1e6)
    result = vector_ops.buffer(data, distance, ctx.flag("dissolve", False))
    return vector_result(result, "buffer", ctx.tag, details={"Distance": f"{distance:g} m"})


def distance_to_features(ctx: Context):
    """Distance to Features: how far every cell is, in a straight line, from the nearest feature (rivers, roads and so on).

    The area comes from the Extent input. If a raster is connected there, the result uses
    exactly its grid, so the two can be combined later. Otherwise a 30 m grid is made around
    the extent's shapes, or around the features themselves.
    """
    features = ctx.vector_input("features", label="the features to measure from (for example Map Features "
                                                  "set to rivers)")
    reference = None
    for parent in ctx.inputs("extent"):
        path = ctx.safe_path(parent.get("rasterPath"))
        if path:
            reference = read_raster(path)
            break
    if reference is not None:
        west, south, east, north = transform_bounds(reference.crs, "EPSG:4326", *reference.bounds())
        bounds = [south, north, west, east]
    else:
        try:
            area = ctx.vector_input("extent")
        except InputError:
            area = features
        minx, miny, maxx, maxy = area.total_bounds
        bounds = [miny, maxy, minx, maxx]
    south, north, west, east = bounds
    pad = 0.02 * max(north - south, east - west)
    grid = stac._target_grid([south - pad, north + pad, west - pad, east + pad], 30)
    crs, transform, width, height, res = grid

    shapes = [g for g in features.to_crs(crs).geometry if g is not None and not g.is_empty]
    burned = rasterize([(g, 1) for g in shapes], out_shape=(height, width), transform=transform, fill=0,
                       dtype=np.uint8, all_touched=True).astype(bool)
    if not burned.any():
        raise InputError("None of the features fall inside this area.")
    distance = ndimage.distance_transform_edt(~burned, sampling=(res, res)).astype(np.float32)
    result = Raster(distance, crs, transform, ["distance"])
    if reference is not None:
        result = align_to(result, reference)
        result.data[:, ~np.isfinite(reference.data[0])] = np.nan
    finite = result.data[0][np.isfinite(result.data[0])]
    preview = {"mode": "continuous", "cmap": "viridis", "vmin": 0, "vmax": float(np.percentile(finite, 98)) if finite.size else 1,
               "unit": "m", "label": "Distance to nearest feature"}
    return raster_result(result, "distance", ctx.tag, preview, {"Features": f"{len(shapes):,}"})


def dissolve(ctx: Context):
    """Merge Shapes: joins shapes into one, or one per value of a field."""
    data = ctx.vector_input()
    field = ctx.text("field")
    return vector_result(vector_ops.dissolve(data, field), "dissolve", ctx.tag,
                         details={"Grouped by": field or "everything"})


# Node type (as named in the frontend) to the function that runs it
HANDLERS = {
    "StacNode": stac_search,
    "LocalFileNode": local_file,
    "WebDataNode": web_data,
    "SlopeNode": slope,
    "AspectNode": aspect,
    "RuggednessNode": ruggedness,
    "HillshadeNode": hillshade,
    "ContourNode": contours,
    "RasterCalcNode": raster_calculator,
    "SpectralIndexNode": spectral_index,
    "ReclassifyNode": reclassify,
    "ClipRasterNode": clip_raster,
    "ZonalStatsNode": zonal_statistics,
    "HandNode": height_above_river,
    "WeightedOverlayNode": weighted_overlay,
    "DistanceNode": distance_to_features,
    "UpscaleNode": resample,
    "ColourMapNode": colour_map,
    "BufferNode": buffer,
    "DissolveNode": dissolve,
    "ReprojectNode": change_crs,
    "VariableNode": variable,
    "ChartNode": chart,
    "FilterNode": filter_rows,
    "DataStepsNode": data_steps,
    "JoinNode": join,
}
