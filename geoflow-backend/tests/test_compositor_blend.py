"""_blend paints only the pixels a layer touches; the result must match the old whole-canvas formula."""
import numpy as np

from compositor import _blend


def old_blend(canvas, colour, alpha, mode):
    a = alpha[..., None]
    top = canvas * colour if mode == "multiply" else colour
    return canvas * (1 - a) + top * a


def test_blend_matches_whole_canvas_formula():
    rng = np.random.default_rng(0)
    canvas = rng.random((40, 50, 3), dtype=np.float32)
    alphas = {"sparse": (rng.random((40, 50)) > 0.9) * 0.45,        # an outline's glow
              "soft": rng.random((40, 50)).astype(np.float32),     # a picture
              "empty": np.zeros((40, 50))}
    colours = {"one": np.array([0.67, 0.23, 1.0], dtype=np.float32),
               "per_pixel": rng.random((40, 50, 3), dtype=np.float32)}
    for alpha in alphas.values():
        for colour in colours.values():
            for mode in ("normal", "multiply"):
                got = canvas.copy()
                _blend(got, colour, alpha, mode)
                assert got.dtype == np.float32
                assert np.allclose(got, old_blend(canvas, colour, alpha, mode), atol=1e-6)
    # a picture's colours come as 0-255 bytes and must paint like the same colours as 0-1 floats
    picture = (colours["per_pixel"] * 255).astype(np.uint8)
    got = canvas.copy()
    _blend(got, picture, alphas["soft"], "normal")
    assert np.allclose(got, old_blend(canvas, picture.astype(np.float32) / 255.0, alphas["soft"], "normal"), atol=1e-6)


def test_blend_in_strips_covers_tall_canvas():
    canvas = np.zeros((600, 3, 3), dtype=np.float32)   # taller than one 256-row strip
    _blend(canvas, np.array([1, 1, 1], dtype=np.float32), np.ones((600, 3)), "normal")
    assert canvas.min() == 1.0
