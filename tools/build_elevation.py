"""Elevation grid for the app's elevation profile and climb (Phase 4).

Reads the free AWS Terrain Tiles (Terrarium PNGs, open data on S3) for the area and writes a plain grid
the phone samples along a route:

    magic "RCE1", int32 version=2, int32 rows, int32 cols,
    float64 south, west, step_lat, step_lon,
    int16 decimetres[rows * cols]   (row 0 is the south edge)

Version 2 (Ryan, 12/27: finer hills) stores each row's first height and then the change from the cell before,
which packs about twice as small; version 1 stored plain heights. Cells are about 10 m, the USGS 3DEP data's own
spacing under the Terrarium tiles (zoom 14 pixels are about 8 m here).

Usage: python3 tools/build_elevation.py WEST SOUTH EAST NORTH out.elev
"""
import io
import math
import struct
import sys
import time
import urllib.request

import numpy as np
from PIL import Image

Z = 14
STEP = 1 / 10800  # a third of an arc-second: about 10 m
URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"


def fetch(url, tries=4):
    for i in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=60) as r:
                return r.read()
        except OSError:
            if i == tries - 1:
                raise
            time.sleep(2 ** i)


def tile_xy(lat, lon, z):
    n = 2 ** z
    x = (lon + 180) / 360 * n
    y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
    return x, y


def main():
    west, south, east, north = map(float, sys.argv[1:5])
    out = sys.argv[5]
    x0, y0 = tile_xy(north, west, Z)
    x1, y1 = tile_xy(south, east, Z)
    tx0, ty0, tx1, ty1 = int(x0), int(y0), int(x1), int(y1)
    w = (tx1 - tx0 + 1) * 256
    h = (ty1 - ty0 + 1) * 256
    mosaic = np.zeros((h, w), dtype=np.float32)
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            img = np.asarray(Image.open(io.BytesIO(fetch(URL.format(z=Z, x=tx, y=ty)))).convert("RGB"), dtype=np.float32)
            elev = img[:, :, 0] * 256 + img[:, :, 1] + img[:, :, 2] / 256 - 32768
            mosaic[(ty - ty0) * 256:(ty - ty0 + 1) * 256, (tx - tx0) * 256:(tx - tx0 + 1) * 256] = elev
    print(f"tiles {(tx1 - tx0 + 1) * (ty1 - ty0 + 1)}, mosaic {w}x{h}, {mosaic.min():.0f}..{mosaic.max():.0f} m")

    rows = int(round((north - south) / STEP)) + 1
    cols = int(round((east - west) / STEP)) + 1
    lats = south + np.arange(rows) * STEP
    lons = west + np.arange(cols) * STEP
    px = np.array([(tile_xy(0, lo, Z)[0] - tx0) * 256 - 0.5 for lo in lons])
    py = np.array([(tile_xy(la, 0, Z)[1] - ty0) * 256 - 0.5 for la in lats])
    gx, gy = np.meshgrid(px, py)
    ix = np.clip(np.floor(gx).astype(int), 0, w - 2)
    iy = np.clip(np.floor(gy).astype(int), 0, h - 2)
    fx = np.clip(gx - ix, 0, 1)
    fy = np.clip(gy - iy, 0, 1)
    v = (mosaic[iy, ix] * (1 - fx) * (1 - fy) + mosaic[iy, ix + 1] * fx * (1 - fy)
         + mosaic[iy + 1, ix] * (1 - fx) * fy + mosaic[iy + 1, ix + 1] * fx * fy)
    dm = np.clip(np.round(v * 10), -32768, 32767).astype(np.int32)
    dm = np.diff(dm, axis=1, prepend=0).astype("<i2")  # version 2: changes along each row
    with open(out, "wb") as f:
        f.write(b"RCE1")
        f.write(struct.pack("<3i", 2, rows, cols))
        f.write(struct.pack("<4d", south, west, STEP, STEP))
        f.write(dm.tobytes())
    print(f"grid {rows}x{cols}, {v.min():.0f}..{v.max():.0f} m, wrote {out}")


if __name__ == "__main__":
    main()
