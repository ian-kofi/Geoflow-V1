"""The "Download JPEG map" button: turns a result into a finished map you can share or print.

The page is laid out from top to bottom: the title (and subtitle, if any), the map picture with
a north arrow and scale bar on it, the legend, and a small "Made with GeoFlow" line with the
date. Everything is drawn with Pillow. The font is DejaVu Sans, which comes with matplotlib,
so it looks the same on every computer.
"""
import io
import math
from datetime import date

from matplotlib import font_manager
from PIL import Image, ImageDraw, ImageFont

PAGE = (255, 255, 255)
TEXT = (30, 30, 30)
MUTED = (110, 110, 110)
MARGIN = 48               # space around the edge of the page, in pixels
MAX_MAP_WIDTH = 2000      # bigger pictures are scaled down to this
MIN_PAGE_WIDTH = 1000     # small pictures sit on a page at least this wide, so the title fits


def _font(size, bold=False):
    """DejaVu Sans at the given size."""
    path = font_manager.findfont(font_manager.FontProperties(family="DejaVu Sans", weight="bold" if bold else "normal"))
    return ImageFont.truetype(path, size)


def _hex(color):
    """'#1a73e8' to (26, 115, 232)."""
    color = color.lstrip("#")
    return tuple(int(color[i:i + 2], 16) for i in (0, 2, 4))


def _fmt(value):
    """A number written neatly for the legend: 0.25, 12.5, 1,250 or 1.2e+06 for very big or small ones."""
    if value is None:
        return "n/a"
    magnitude = abs(value)
    if magnitude != 0 and (magnitude < 0.01 or magnitude >= 100000):
        return f"{value:.1e}"
    return f"{value:,.2f}".rstrip("0").rstrip(".") if magnitude < 100 else f"{value:,.0f}"


def _nice_distance(max_km):
    """The biggest round distance (1, 2 or 5 followed by zeros, like 20 or 500) up to max_km."""
    exponent = math.floor(math.log10(max_km))
    for step in (5, 2, 1):
        if step * 10 ** exponent <= max_km:
            return step * 10 ** exponent
    return 10 ** exponent


def _text_width(draw, text, font):
    """How wide a piece of text will be, in pixels."""
    left, _, right, _ = draw.textbbox((0, 0), text, font=font)
    return right - left


def _legend_height(legend):
    """How much room the legend needs, so the page can be made the right height before drawing.

    Photos (type "rgb") have no legend. Classes need a row each, and a colour scale a fixed space.
    """
    if not legend or legend.get("type") == "rgb":
        return 0
    if legend.get("type") == "categorical":
        return 34 + 30 * len(legend.get("classes", []))
    return 90


def _draw_legend(draw, legend, x, y, width):
    """Draws the legend with its top left corner at (x, y).

    For classes (like Low, Moderate, High) that's a coloured square and label for each, with
    the share of the area. For a continuous value (like height) it's a colour bar with the
    lowest and highest values under each end.
    """
    title_font, font = _font(20, bold=True), _font(18)
    unit = f" {legend.get('unit')}" if legend.get("unit") else ""
    if legend.get("label"):
        draw.text((x, y), str(legend["label"]), font=title_font, fill=TEXT)
    y += 32
    if legend.get("type") == "categorical":
        for cat in legend.get("classes", []):
            draw.rectangle([x, y + 2, x + 22, y + 22], fill=_hex(cat["color"]), outline=(180, 180, 180))
            share = f"   {cat['percent']}% of area" if cat.get("percent") is not None else ""
            draw.text((x + 34, y), f"{cat['label']}{share}", font=font, fill=TEXT)
            y += 30
        return
    # The colour bar: one line of pixels at a time, blending between the legend's colour stops
    colours = [_hex(c) for c in legend.get("colors", [])] or [(0, 0, 0), (255, 255, 255)]
    bar_w, bar_h = min(width, 520), 22
    for i in range(bar_w):
        t = i / max(bar_w - 1, 1) * (len(colours) - 1)
        a, b = colours[int(t)], colours[min(int(t) + 1, len(colours) - 1)]
        f = t - int(t)
        draw.line([(x + i, y), (x + i, y + bar_h)], fill=tuple(round(a[k] + (b[k] - a[k]) * f) for k in range(3)))
    draw.rectangle([x, y, x + bar_w, y + bar_h], outline=(170, 170, 170))
    low, high = f"{_fmt(legend.get('min'))}{unit}", f"{_fmt(legend.get('max'))}{unit}"
    draw.text((x, y + bar_h + 6), low, font=font, fill=MUTED)
    draw.text((x + bar_w - _text_width(draw, high, font), y + bar_h + 6), high, font=font, fill=MUTED)


def _draw_north_arrow(draw, x, y):
    """A simple arrow with an N under it. The pictures always have north at the top."""
    draw.polygon([(x, y), (x - 14, y + 34), (x, y + 26), (x + 14, y + 34)], fill=TEXT)
    draw.text((x, y + 40), "N", font=_font(18, bold=True), fill=TEXT, anchor="mt")


def _draw_scale_bar(draw, bounds, map_box):
    """Draws a scale bar in the bottom left corner of the map.

    bounds is the area the picture covers, as [south, north, west, east]. The distance per pixel
    is worked out at the middle latitude, since web map pictures stretch towards the poles. The
    bar is about a quarter of the map's width, rounded to a tidy distance.
    """
    south, north, west, east = bounds
    left, top, right, bottom = map_box
    km_per_px = (east - west) * 111.32 * math.cos(math.radians((south + north) / 2)) / max(right - left, 1)
    if km_per_px <= 0:
        return
    distance = _nice_distance(km_per_px * (right - left) * 0.25)
    length = distance / km_per_px
    x, y = left + 16, bottom - 30
    draw.rectangle([x - 8, y - 26, x + length + 8 + 60, y + 14], fill=(255, 255, 255))
    draw.rectangle([x, y, x + length, y + 8], fill=TEXT)
    draw.rectangle([x + length / 2, y, x + length, y + 8], fill=(255, 255, 255), outline=TEXT)
    label = f"{distance:g} km" if distance >= 1 else f"{distance * 1000:g} m"
    draw.text((x, y - 22), label, font=_font(16), fill=TEXT)


def export_jpeg(image_path, title, subtitle="", legend=None, bounds=None, quality=92):
    """Builds the finished map page and returns it as JPEG bytes.

    image_path  the result's picture
    legend      the result's legend, if it has one
    bounds      the area the picture covers; without it there's no scale bar
    """
    picture = Image.open(image_path).convert("RGBA")
    if picture.width > MAX_MAP_WIDTH:
        picture = picture.resize((MAX_MAP_WIDTH, round(picture.height * MAX_MAP_WIDTH / picture.width)), Image.LANCZOS)
    # JPEG has no transparency, so see-through parts of the picture become white
    flattened = Image.new("RGBA", picture.size, PAGE + (255,))
    flattened.alpha_composite(picture)

    width = max(picture.width + 2 * MARGIN, MIN_PAGE_WIDTH)
    title_font, sub_font, foot_font = _font(40, bold=True), _font(22), _font(16)
    header = MARGIN + 52 + (34 if subtitle else 0) + 20
    legend_h = _legend_height(legend)
    height = header + picture.height + 24 + (legend_h + 16 if legend_h else 0) + 40 + MARGIN

    page = Image.new("RGB", (width, height), PAGE)
    draw = ImageDraw.Draw(page)
    draw.text((MARGIN, MARGIN), title, font=title_font, fill=TEXT)
    if subtitle:
        draw.text((MARGIN, MARGIN + 54), subtitle, font=sub_font, fill=MUTED)

    map_x = (width - picture.width) // 2
    page.paste(flattened.convert("RGB"), (map_x, header))
    map_box = (map_x, header, map_x + picture.width, header + picture.height)
    draw.rectangle([map_box[0] - 1, map_box[1] - 1, map_box[2], map_box[3]], outline=(200, 200, 200))
    _draw_north_arrow(draw, map_box[2] - 34, map_box[1] + 14)
    if bounds and len(bounds) == 4:
        _draw_scale_bar(draw, [float(v) for v in bounds], map_box)

    y = map_box[3] + 24
    if legend_h:
        _draw_legend(draw, legend, MARGIN, y, width - 2 * MARGIN)
        y += legend_h + 16
    footer = f"Made with GeoFlow · {date.today():%d %B %Y}"
    draw.text((MARGIN, y + 8), footer, font=foot_font, fill=MUTED)

    buffer = io.BytesIO()
    page.save(buffer, "JPEG", quality=quality, optimize=True)
    return buffer.getvalue()


# The SVG version of the same page. Shapes are drawn as real paths, so they stay sharp at any
# size and can be edited in Illustrator or Inkscape; a picture (a photo or analysis result) is
# embedded as it is.

FONT = "DejaVu Sans, Arial, sans-serif"
SVG_MAP_WIDTH = 1200      # the map's width on the page when it's drawn from shapes


def _esc(text):
    return str(text).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def _rgb(c):
    return "#%02x%02x%02x" % tuple(c)


def _svg_text(x, y, text, size, fill=TEXT, bold=False, anchor="start"):
    weight = ' font-weight="bold"' if bold else ""
    return (f'<text x="{x:.1f}" y="{y:.1f}" font-family="{FONT}" font-size="{size}"{weight} fill="{_rgb(fill)}" '
            f'text-anchor="{anchor}" dominant-baseline="hanging">{_esc(text)}</text>')


def _svg_shapes(vector_path, legend, box_w):
    """The shapes drawn the same way as their picture (render_vector), but as SVG, sized box_w
    wide. Returns the SVG element, its height, and the area as [south, north, west, east]."""
    import os
    import re as _re
    import uuid
    import geopandas as gpd
    from spatial.vector_io import OUTPUT_DIR, render_vector

    gdf = gpd.read_file(vector_path).to_crs(epsg=4326)
    if gdf.empty:
        raise ValueError("The shapes are empty, so there's nothing to draw.")
    legend = legend or {}
    column = legend.get("column") if legend.get("column") in gdf.columns else None
    name = render_vector(gdf, "svg_export", uuid.uuid4().hex[:8], column=column, cmap=legend.get("cmap") or "viridis", ext="svg")
    path = os.path.join(OUTPUT_DIR, name)
    try:
        with open(path, encoding="utf-8") as f:
            text = f.read()
    finally:
        os.remove(path)
    svg = text[text.index("<svg"):]
    view = _re.search(r'viewBox="([\d.\s-]+)"', svg)
    w, h = (float(v) for v in view.group(1).split()[2:4])
    box_h = round(box_w * h / w)
    head_end = svg.index(">")
    head = _re.sub(r'\s(width|height)="[^"]*"', "", svg[:head_end])
    svg = f'{head} width="{box_w}" height="{box_h}"{svg[head_end:]}'
    # shortcut: the scale bar ignores the 0.1 inch margin matplotlib leaves round the drawing (about 2%)
    minx, miny, maxx, maxy = gdf.total_bounds
    pad = max(maxx - minx, maxy - miny, 1e-4) * 0.04
    return svg, box_h, [miny - pad, maxy + pad, minx - pad, maxx + pad]


def export_svg(image_path, title, subtitle="", legend=None, bounds=None, vector_path=None):
    """Builds the finished map page as SVG text: the same layout as the JPEG, with the shapes
    drawn as paths when vector_path is given, and the picture embedded otherwise."""
    import base64

    if vector_path:
        map_w = SVG_MAP_WIDTH
        map_body, map_h, bounds = _svg_shapes(vector_path, legend, map_w)
    else:
        picture = Image.open(image_path).convert("RGBA")
        if picture.width > MAX_MAP_WIDTH:
            picture = picture.resize((MAX_MAP_WIDTH, round(picture.height * MAX_MAP_WIDTH / picture.width)), Image.LANCZOS)
        buffer = io.BytesIO()
        picture.save(buffer, "PNG", optimize=True)
        map_w, map_h = picture.size
        data = base64.b64encode(buffer.getvalue()).decode()
        map_body = f'<image width="{map_w}" height="{map_h}" href="data:image/png;base64,{data}"/>'

    width = max(map_w + 2 * MARGIN, MIN_PAGE_WIDTH)
    header = MARGIN + 52 + (34 if subtitle else 0) + 20
    legend_h = _legend_height(legend)
    height = header + map_h + 24 + (legend_h + 16 if legend_h else 0) + 40 + MARGIN
    map_x = (width - map_w) // 2
    left, top, right, bottom = map_x, header, map_x + map_w, header + map_h

    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">',
             f'<rect width="{width}" height="{height}" fill="{_rgb(PAGE)}"/>',
             _svg_text(MARGIN, MARGIN, title, 40, bold=True)]
    if subtitle:
        parts.append(_svg_text(MARGIN, MARGIN + 54, subtitle, 22, fill=MUTED))
    parts.append(f'<g transform="translate({left} {top})">\n{map_body}\n</g>')
    parts.append(f'<rect x="{left - 0.5}" y="{top - 0.5}" width="{map_w + 1}" height="{map_h + 1}" fill="none" stroke="#c8c8c8"/>')

    # North arrow
    ax, ay = right - 34, top + 14
    parts.append(f'<polygon points="{ax},{ay} {ax - 14},{ay + 34} {ax},{ay + 26} {ax + 14},{ay + 34}" fill="{_rgb(TEXT)}"/>')
    parts.append(_svg_text(ax, ay + 40, "N", 18, bold=True, anchor="middle"))

    # Scale bar, worked out as in _draw_scale_bar
    if bounds and len(bounds) == 4:
        south, north, west, east = [float(v) for v in bounds]
        km_per_px = (east - west) * 111.32 * math.cos(math.radians((south + north) / 2)) / max(map_w, 1)
        if km_per_px > 0:
            distance = _nice_distance(km_per_px * map_w * 0.25)
            length = distance / km_per_px
            x, y = left + 16, bottom - 30
            label = f"{distance:g} km" if distance >= 1 else f"{distance * 1000:g} m"
            parts += [f'<rect x="{x - 8}" y="{y - 26}" width="{length + 76:.1f}" height="40" fill="#ffffff"/>',
                      f'<rect x="{x}" y="{y}" width="{length / 2:.1f}" height="8" fill="{_rgb(TEXT)}"/>',
                      f'<rect x="{x + length / 2:.1f}" y="{y}" width="{length / 2:.1f}" height="8" fill="#ffffff" stroke="{_rgb(TEXT)}"/>',
                      _svg_text(x, y - 22, label, 16)]

    # Legend, as in _draw_legend
    y = bottom + 24
    if legend_h:
        unit = f" {legend.get('unit')}" if legend.get("unit") else ""
        if legend.get("label"):
            parts.append(_svg_text(MARGIN, y, legend["label"], 20, bold=True))
        ly = y + 32
        if legend.get("type") == "categorical":
            for cat in legend.get("classes", []):
                share = f"   {cat['percent']}% of area" if cat.get("percent") is not None else ""
                parts += [f'<rect x="{MARGIN}" y="{ly + 2}" width="22" height="20" fill="{_esc(cat["color"])}" stroke="#b4b4b4"/>',
                          _svg_text(MARGIN + 34, ly, f"{cat['label']}{share}", 18)]
                ly += 30
        else:
            colours = legend.get("colors") or ["#000000", "#ffffff"]
            bar_w = min(width - 2 * MARGIN, 520)
            stops = "".join(f'<stop offset="{i / max(len(colours) - 1, 1):.3f}" stop-color="{_esc(c)}"/>' for i, c in enumerate(colours))
            parts += [f'<defs><linearGradient id="scale">{stops}</linearGradient></defs>',
                      f'<rect x="{MARGIN}" y="{ly}" width="{bar_w}" height="22" fill="url(#scale)" stroke="#aaaaaa"/>',
                      _svg_text(MARGIN, ly + 28, f"{_fmt(legend.get('min'))}{unit}", 18, fill=MUTED),
                      _svg_text(MARGIN + bar_w, ly + 28, f"{_fmt(legend.get('max'))}{unit}", 18, fill=MUTED, anchor="end")]
        y += legend_h + 16
    parts.append(_svg_text(MARGIN, y + 8, f"Made with GeoFlow · {date.today():%d %B %Y}", 16, fill=MUTED))
    parts.append("</svg>")
    return "\n".join(parts)
