"""Regenerate reference TIFFs with numpy, tifffile and imagecodecs."""
from pathlib import Path
import numpy as np
import tifffile
from PIL import Image

target = Path(__file__).parent / "fixtures"
target.mkdir(exist_ok=True)

def write(name, data, **options):
    tifffile.imwrite(target / (name + ".tif"), data, metadata=None,
                     photometric=options.pop("photometric", "minisblack"), **options)

for dtype, values in [
    ("uint8", [0, 64, 128, 255]),
    ("uint16", [0, 1000, 32768, 65535]),
    ("uint32", [0, 65536, 2147483648, 4294967295]),
    ("int8", [-128, -1, 0, 127]),
    ("int16", [-32768, -100, 0, 32767]),
    ("int32", [-2147483648, -100000, 0, 2147483647]),
    ("float16", [-1.0, 0.0, 0.5, 2.0]),
    ("float32", [-5.5, 0.0, 0.5, 100.25]),
    ("float64", [-1e100, -0.25, 0.5, 1e100]),
]:
    for order in ("<", ">"):
        name = dtype + ("-le" if order == "<" else "-be")
        write(name, np.array(values, dtype=dtype).reshape(2, 2), byteorder=order)

for order in ("<", ">"):
    suffix = "le" if order == "<" else "be"
    for dtype in ("uint16", "uint32", "int16", "float32", "float64"):
        write(dtype + "-predictor-" + suffix,
              np.array([[1, 300, 301], [1000, 2, 8000]], dtype=dtype),
              compression="deflate", predictor=True, rowsperstrip=1, byteorder=order)
    write("packed12-" + suffix, iter([bytes.fromhex("000001800fff0050070641f4")]),
          shape=(2, 4), dtype="uint16", bitspersample=12, byteorder=order)

write("bilevel", np.array([[False, True, False], [True, False, True]]))
for compression in ("group3", "group4"):
    Image.fromarray(np.array([[False, True, False], [True, False, True]])).save(target / (compression + ".tif"), compression=compression)
write("white-is-zero", np.array([[0, 64], [128, 255]], dtype="uint8"), photometric="miniswhite")
write("nonfinite", np.array([[float("nan"), float("inf"), -float("inf")], [-2, 0, 2]], dtype="float32"))
write("nodata", np.array([[-9999, 0], [50, 100]], dtype="int16"), extratags=[(42113, "s", 0, "-9999", False)])
write("constant", np.full((2, 2), 128, dtype="uint8"))
write("rgb16", np.array([[[65535, 0, 0], [0, 65535, 0]], [[0, 0, 65535], [32768, 32768, 32768]]], dtype="uint16"), photometric="rgb")
write("rgb-planar", np.array([[[255, 0], [0, 128]], [[0, 255], [0, 128]], [[0, 0], [255, 128]]], dtype="uint8"), photometric="rgb", planarconfig="separate")
write("rgba", np.array([[[255, 0, 0, 128], [0, 255, 0, 255]]], dtype="uint8"), photometric="rgb", extrasamples="unassalpha")
write("gray-alpha", np.array([[[10, 0], [20, 128], [40, 255]]], dtype="uint8"), extrasamples="unassalpha")
write("gray-associated-alpha", np.array([[[10, 0], [20, 128], [40, 255]]], dtype="uint8"), extrasamples="assocalpha")
write("uint64-unsupported", np.array([[0, 2**63]], dtype="uint64"))
write("stack", np.array([[[0, 25], [50, 100]], [[100, 125], [150, 200]], [[200, 225], [250, 300]]], dtype="uint16"))
write("short-stack", np.array([[[0, 250], [500, 1000]], [[1000, 1250], [1500, 2000]]], dtype="uint16"))
write("tiled", np.arange(32 * 48, dtype="uint16").reshape(32, 48), tile=(16, 16), compression="lzw")
write("bigtiff", np.array([[0, 1000], [32768, 65535]], dtype="uint16"), bigtiff=True)
with tifffile.TiffWriter(target / "variable-size.tif") as writer:
    writer.write(np.zeros((2, 3), dtype="uint8"), metadata=None)
    writer.write(np.full((4, 2), 255, dtype="uint8"), metadata=None)
with tifffile.TiffWriter(target / "overview.tif") as writer:
    writer.write(np.ones((4, 4), dtype="uint8"), metadata=None)
    writer.write(np.ones((2, 2), dtype="uint8"), subfiletype=1, metadata=None)

y, x = np.mgrid[-1:1:128j, -1:1:160j]
volume = np.stack([np.exp(-((x - (i - 2) * 0.05)**2 + y**2) * 8) * 3000
                   + np.exp(-((x + 0.5)**2 + (y - 0.4)**2) * 120) * (i + 1) * 500
                   for i in range(5)])
write("preview-a", volume.astype("uint16"), compression="deflate")
write("preview-b", (volume[:3] * 0.45).astype("float32"), compression="deflate", predictor=True)
write("preview-c", (volume - 1500).astype("int16"), compression="lzw")
print(f"Generated {len(list(target.glob('*.tif')))} TIFF fixtures in {target}")
