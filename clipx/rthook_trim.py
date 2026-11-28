"""Stub unused optional visualization imports pulled eagerly by mediapipe.tasks.python.vision.drawing_utils."""
import importlib.util
import sys
import types

if importlib.util.find_spec("cv2") is None and "cv2" not in sys.modules:
    sys.modules["cv2"] = types.ModuleType("cv2")

if importlib.util.find_spec("matplotlib") is None and "matplotlib" not in sys.modules:
    _mpl = types.ModuleType("matplotlib")
    _plt = types.ModuleType("matplotlib.pyplot")
    _mpl.pyplot = _plt
    sys.modules["matplotlib"] = _mpl
    sys.modules["matplotlib.pyplot"] = _plt
