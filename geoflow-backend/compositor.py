"""Draws an outline and map features on top of a background picture, for the Combine Layers node.

The background can be a satellite photo or an analysis result. Roads, rivers and other
features are painted onto it pixel by pixel, each road with a thin dark edge so it stands out,
and the outline goes on last in purple.

Everything is done in Web Mercator (EPSG:3857), the projection the satellite tiles use. Doing
it in plain latitude and longitude would put the roads many pixels away from where they
appear on a country sized photo.
"""
import os
import math

import numpy as np
import geopandas as gpd
from PIL import Image
from rasterio.transform import from_bounds
from rasterio.features import rasterize as rio_rasterize
from scipy.ndimage import binary_dilation

from matplotlib import colormaps

from plotting import LAYER_COLORS

EARTH_RADIUS = 6378137.0
MAX_LAT = 85.05112878     # web maps stop at this latitude
MAX_SIZE = 2048           # longest side of the finished picture, in pixels
PADDING = 0.03            # margin around the outline, as a share of its size

# Colours are stored as 0 to 1 values so they can be blended with simple sums.
BACKGROUND = np.array([11, 15, 26], dtype=np.float32) / 255.0      # used when there's no background picture
INSIDE_FILL = np.array([26, 37, 71], dtype=np.float32) / 255.0     # fills the outline in that case
BOUNDARY_COLOR = np.array([0.67, 0.23, 1.0], dtype=np.float32)     # purple outline
CASING_COLOR = np.array([0.08, 0.08, 0.1], dtype=np.float32)       # dark edge along roads and rivers
PAGE = np.array([244, 244, 245], dtype=np.float32) / 255.0         # light grey around backgrounds already cut to the outline
OUTSIDE_DIM = 0.4         # how bright the photo stays outside the outline

# Pillow renamed these constants; this works with old and new versions
_EXTENT = getattr(Image, "Transform", Image).EXTENT
_BICUBIC = getattr(Image, "Resampling", Image).BICUBIC


def _hex_to_rgb(color):
    """'#facc15' to an array of three 0 to 1 values."""
    color = color.lstrip("#")
    return np.array([int(color[i:i + 2], 16) for i in (0, 2, 4)], dtype=np.float32) / 255.0


OVERLAY_COLORS = {name: _hex_to_rgb(c) for name, c in LAYER_COLORS.items()}


def lonlat_to_mercator(lon, lat):
    """Longitude and latitude to Web Mercator metres."""
    lat = max(-MAX_LAT, min(MAX_LAT, lat))
    return (EARTH_RADIUS * math.radians(lon),
            EARTH_RADIUS * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)))


def _to_mercator(gdf):
    """Reprojects shapes to Web Mercator, first trimming anything beyond the poles it can't show."""
    gdf = gdf.to_crs(epsg=4326)
    gdf = gdf.set_geometry(gdf.geometry.clip_by_rect(-180, -MAX_LAT, 180, MAX_LAT))
    gdf = gdf[~gdf.geometry.is_empty & gdf.geometry.notna()]
    return gdf.to_crs(epsg=3857)


def _burn(geoms, shape, transform, all_touched=False):
    """A True and False grid marking the pixels the shapes cover.

    With all_touched, every pixel a line passes through counts, which keeps thin lines unbroken.
    """
    shapes = [(g, 1) for g in geoms if g is not None and not g.is_empty]
    if not shapes:
        return np.zeros(shape, dtype=bool)
    return rio_rasterize(shapes, out_shape=shape, transform=transform, fill=0,
                         dtype=np.uint8, all_touched=all_touched).astype(bool)


def _burn_by_value(gdf, overlay, shape, transform):
    """The pixels the shapes cover, and for every pixel the colour of its value on the overlay's
    colour scale (cmap, from vmin to vmax)."""
    values = gdf[overlay["column"]].astype(float)
    vmin = float(values.min() if overlay.get("vmin") is None else overlay["vmin"])
    vmax = float(values.max() if overlay.get("vmax") is None else overlay["vmax"])
    span = (vmax - vmin) or 1.0
    steps = np.clip(np.round((values - vmin) / span * 254), 0, 254).astype(int) + 1   # 1 to 255, 0 is empty
    grid = rio_rasterize([(g, int(v)) for g, v in zip(gdf.geometry, steps) if g is not None and not g.is_empty],
                         out_shape=shape, transform=transform, fill=0, dtype=np.uint8, all_touched=True)
    lut = colormaps[overlay.get("cmap") or "viridis"](np.linspace(0, 1, 255))[:, :3].astype(np.float32)
    return grid > 0, lut[np.maximum(grid.astype(int) - 1, 0)]


def _load_picture(path, bounds, extent, size):
    """A picture stretched onto the output area: its colours and how see-through each pixel is,
    both as 0 to 1 values. Pictures cut to an outline, and analysis results, are see-through
    outside their data, so the layers below show there.

    bounds is the area the picture covers ([south, north, west, east]), extent the output area
    in Web Mercator metres and size the output's width and height in pixels.
    """
    minx, miny, maxx, maxy = extent
    width, height = size
    img = Image.open(path).convert("RGBA")
    img_w, img_h = img.size
    if bounds:
        south, north, west, east = (float(v) for v in bounds)
        src_x0, src_y0 = lonlat_to_mercator(west, south)
        src_x1, src_y1 = lonlat_to_mercator(east, north)
    else:
        src_x0, src_y0, src_x1, src_y1 = minx, miny, maxx, maxy

    # Which part of the source picture, in pixels, matches the output area. It can reach past
    # the picture's edges, and anything out there is see-through.
    px0 = (minx - src_x0) / (src_x1 - src_x0) * img_w
    px1 = (maxx - src_x0) / (src_x1 - src_x0) * img_w
    py0 = (src_y1 - maxy) / (src_y1 - src_y0) * img_h
    py1 = (src_y1 - miny) / (src_y1 - src_y0) * img_h

    # When shrinking a lot, average the pixels down first. Going straight to the final size
    # would make the picture look grainy and jagged.
    factor = int(min((px1 - px0) / width, (py1 - py0) / height))
    if factor >= 2:
        img = img.reduce(factor)
        px0, px1, py0, py1 = px0 / factor, px1 / factor, py0 / factor, py1 / factor

    out = np.asarray(img.transform((width, height), _EXTENT, (px0, py0, px1, py1), resample=_BICUBIC,
                                   fillcolor=(0, 0, 0, 0)))
    del img
    # Colours stay 0-255 bytes (_blend scales them strip by strip): a float copy is 45 MB at 2048 px
    return out[..., :3], out[..., 3].astype(np.float32) / 255.0


def _blend(canvas, colour, alpha, mode):
    """Paints one layer onto the canvas: `colour` (one colour, or one per pixel) wherever `alpha`
    says how strongly. "multiply" darkens what is below instead of covering it, the usual way to
    lay a hillshade's shadows onto colours."""
    # In strips of rows, only the pixels the layer touches, in float32: whole-canvas float64
    # temporaries took ~350 MB at 2048 px and crashed the 512 MB host (HTTP 502, 2026-12-08).
    per_pixel = np.ndim(colour) == 3   # one colour per pixel, or one for all
    for r0 in range(0, canvas.shape[0], 256):
        rows = slice(r0, r0 + 256)
        mask = alpha[rows] > 0
        if not mask.any():
            continue
        strip = canvas[rows]   # a view: writing to it paints the canvas
        a = alpha[rows][mask].astype(np.float32)[:, None]
        below = strip[mask]
        col = colour[rows][mask] if per_pixel else colour
        if col.dtype == np.uint8:   # a picture's colours come as bytes
            col = col.astype(np.float32) / 255.0
        top = below * col if mode == "multiply" else col
        strip[mask] = below * (1 - a) + top * a


def composite_layers(base_geojson_path, layers, tag="", max_size=MAX_SIZE, extent=None):
    """Makes the Combine Layers picture from a stack of layers and returns its file name in outputs/.

    base_geojson_path  the outline, which sets the picture's area and darkens a photo outside it.
                       Optional: without one the area is `extent` ([south, north, west, east]),
                       or else the features' own extent.
    layers             bottom to top, each with "kind" ("picture", "features" or "outline"),
                       "opacity" (0 to 1) and "blend" ("normal" or "multiply"), plus:
                       picture: "path" and "bounds"; features: "path", "layer_type" and
                       optionally "column", "cmap", "vmin", "vmax" to colour by a value.
    """
    os.makedirs("outputs", exist_ok=True)
    output_filename = f"composite_{tag}.png" if tag else "composite.png"
    output_path = os.path.join("outputs", output_filename)

    base_gdf = None
    if base_geojson_path:
        base_gdf = _to_mercator(gpd.read_file(base_geojson_path))
        if base_gdf.empty:
            raise ValueError("Base boundary has no usable geometry")
        minx, miny, maxx, maxy = base_gdf.total_bounds
    elif extent:
        south, north, west, east = extent
        (minx, miny), (maxx, maxy) = lonlat_to_mercator(west, south), lonlat_to_mercator(east, north)
    else:
        boxes = [_to_mercator(gpd.read_file(l["path"])).total_bounds for l in layers
                 if l["kind"] == "features" and os.path.exists(l["path"])]
        if not boxes:
            raise ValueError("Nothing to combine")
        minx, miny = min(b[0] for b in boxes), min(b[1] for b in boxes)
        maxx, maxy = max(b[2] for b in boxes), max(b[3] for b in boxes)
    pad = PADDING * max(maxx - minx, maxy - miny)
    minx, miny, maxx, maxy = minx - pad, miny - pad, maxx + pad, maxy + pad

    # Keep the area's real shape rather than squashing it into a square.
    span_x, span_y = maxx - minx, maxy - miny
    if span_x >= span_y:
        width, height = max_size, max(1, round(max_size * span_y / span_x))
    else:
        width, height = max(1, round(max_size * span_x / span_y)), max_size
    shape = (height, width)
    transform = from_bounds(west=minx, south=miny, east=maxx, north=maxy, width=width, height=height)

    pictures = [l for l in layers if l["kind"] == "picture"]
    # Without an outline the whole picture counts as inside
    inside = _burn(base_gdf.geometry, shape, transform) if base_gdf is not None else np.ones(shape, dtype=bool)
    # Pictures go on a light page, so see-through parts look clean. Features alone go on dark
    # blue with the outline filled in, as before.
    canvas = np.empty((height, width, 3), dtype=np.float32)
    canvas[:] = PAGE if pictures else BACKGROUND
    if not pictures and base_gdf is not None:
        canvas[inside] = INSIDE_FILL
    casing_width = max(1, round(max(width, height) / 1400))
    painted = np.zeros(shape, dtype=np.float32)   # how much of each pixel pictures have covered

    for layer in layers:
        opacity = max(0.0, min(1.0, float(layer.get("opacity", 1))))
        mode = "multiply" if layer.get("blend") == "multiply" else "normal"
        if opacity <= 0:
            continue
        try:
            if layer["kind"] == "picture":
                colour, alpha = _load_picture(layer["path"], layer.get("bounds"), (minx, miny, maxx, maxy), (width, height))
                _blend(canvas, colour, alpha * opacity, mode)
                painted = np.maximum(painted, alpha * opacity)
            elif layer["kind"] == "features":
                gdf = _to_mercator(gpd.read_file(layer["path"])).cx[minx:maxx, miny:maxy]
                if gdf.empty:
                    continue
                layer_type = layer.get("layer_type") or "default"
                if layer.get("column") in gdf.columns:
                    # An analysis result coloured by a value (contour heights, an average per
                    # area) keeps the colours of its own legend.
                    burned, colour = _burn_by_value(gdf, layer, shape, transform)
                    burned &= inside
                else:
                    # all_touched keeps thin lines unbroken on big maps, and combining with
                    # `inside` keeps them within the outline.
                    burned = _burn(gdf.geometry, shape, transform, all_touched=layer_type != "buildings") & inside
                    colour = OVERLAY_COLORS.get(layer_type, OVERLAY_COLORS["default"])
                if layer_type != "buildings":
                    # A dark edge along each line, like on a road atlas, so it's easy to see on any background.
                    casing = binary_dilation(burned, iterations=casing_width) & ~burned & inside
                    _blend(canvas, CASING_COLOR, casing * (0.6 * opacity), "normal")
                _blend(canvas, colour, burned * opacity, mode)
            elif layer["kind"] == "outline" and base_gdf is not None:
                # A solid purple line with a soft glow either side of it
                line_width = max(1, round(max(width, height) / 1000))
                edge = _burn(base_gdf.geometry.boundary, shape, transform, all_touched=True)
                if line_width > 1:
                    edge = binary_dilation(edge, iterations=line_width - 1)
                glow = binary_dilation(edge, iterations=line_width + 2) & ~edge
                _blend(canvas, BOUNDARY_COLOR, glow * (0.45 * opacity), "normal")
                _blend(canvas, BOUNDARY_COLOR, edge * opacity, "normal")
        except Exception as e:
            print(f"Error drawing layer {layer.get('path')}: {e}")
        if pictures and layer is pictures[-1] and base_gdf is not None:
            # Once the pictures are down, dim them outside the outline so the place stands out.
            # Only where they cover: pictures already cut to the outline keep a clean page round them.
            for r0 in range(0, height, 256):   # in strips, as _blend does, to keep memory low
                rows = slice(r0, r0 + 256)
                outside = ~inside[rows]
                strip = canvas[rows]
                strip[outside] *= (1 - (1 - OUTSIDE_DIM) * painted[rows][outside])[:, None]
    Image.fromarray((np.clip(canvas, 0, 1) * 255).astype(np.uint8)).save(output_path)
    print(f"Composite saved: {output_path} ({width}x{height})")
    return output_filename
