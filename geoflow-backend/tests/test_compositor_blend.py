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
