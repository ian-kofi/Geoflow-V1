import pandas as pd, pytest
from spatial.common import InputError
from spatial.formulas import evaluate_frame, pandas_code

DF = pd.DataFrame({"height_MS": [10.0, 20.0, 30.0, None], "name": ["a", "tower", "b", "c"], "Height (m)": [1, 2, 3, 4]})

def test_arithmetic_makes_a_column():
    assert list(evaluate_frame("height_MS * 2", DF, {}).fillna(-1)) == [20, 40, 60, -1]

def test_statistic_gives_a_number():
    assert evaluate_frame("mean(height_MS)", DF, {}) == 20.0
    assert evaluate_frame("percentile(height_MS, 50)", DF, {}) == 20.0

def test_value_names_and_single_equals():
    assert list(evaluate_frame("height_MS > avg", DF, {"avg": 15})) == [False, True, True, False]
    assert list(evaluate_frame("name = 'tower'", DF, {})) == [False, True, False, False]

def test_backticks_for_awkward_names():
    assert list(evaluate_frame("`Height (m)` + 1", DF, {})) == [2, 3, 4, 5]

def test_text_and_empty_helpers():
    assert list(evaluate_frame("contains(name, 'TOW')", DF, {})) == [False, True, False, False]
    assert list(evaluate_frame("isempty(height_MS)", DF, {})) == [False, False, False, True]

@pytest.mark.parametrize("bad, words", [
    ("name * 2", "'name' holds text"),
    ("nope + 1", "no column or value named 'nope'"),
    ("__import__('os')", "is not allowed"),
    ("height_MS +", "Couldn't read"),
])
def test_plain_errors(bad, words):
    with pytest.raises(InputError, match=words):
        evaluate_frame(bad, DF, {})

def test_pandas_code():
    assert pandas_code("height_MS > avg", {"avg"}) == "df['height_MS'] > avg"
    assert pandas_code("mean(height_MS)", set()) == "df['height_MS'].mean()"
