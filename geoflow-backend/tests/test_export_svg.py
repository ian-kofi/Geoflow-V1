import xml.etree.ElementTree as ET
import geopandas as gpd
from PIL import Image
from shapely.geometry import box
from exporter import export_svg


def test_shapes_come_out_as_paths(tmp_path):
    path = tmp_path / "b.geojson"
    gpd.GeoDataFrame({"h": [10.0, 60.0]}, geometry=[box(0, 0, 0.01, 0.01), box(0.02, 0, 0.03, 0.01)], crs=4326).to_file(path)
    legend = {"type": "continuous", "label": "Height", "min": 10, "max": 60, "colors": ["#440154", "#fde725"], "cmap": "viridis", "column": "h"}
    svg = export_svg(None, "Tall <buildings>", legend=legend, vector_path=str(path))
    ET.fromstring(svg)                                 # well formed
    assert "Tall &lt;buildings&gt;" in svg
    assert svg.count("<svg") == 2 and "<path" in svg   # the shapes nested as real paths
    assert "<image" not in svg
    assert " km</text>" in svg or " m</text>" in svg  # a scale bar


def test_a_picture_is_embedded(tmp_path):
    pic = tmp_path / "p.png"
    Image.new("RGB", (40, 20), (200, 0, 0)).save(pic)
    svg = export_svg(str(pic), "Photo")
    ET.fromstring(svg)
    assert 'href="data:image/png;base64,' in svg
