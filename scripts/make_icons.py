#!/usr/bin/env python3
"""Generates the app icons: a dark tile with a 300-degree ring and a small hub.

Pure stdlib (zlib + struct), so it runs anywhere the project builds.
Usage: python3 scripts/make_icons.py
"""
import math
import os
import struct
import zlib

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public", "icons")
SIZES = (180, 192, 512)

BG = (14, 17, 22)
TRACK = (29, 37, 49)
ARC = (34, 197, 94)
HUB = (232, 238, 247)
ARC_DEG = 300.0
SS = 3  # supersampling per axis


def px_at(x, y, size):
    """Colour for one sample point."""
    cx = cy = (size - 1) / 2.0
    r = size * 0.365
    w = size * 0.072
    dx, dy = x - cx, y - cy
    dist = math.hypot(dx, dy)

    # angle measured clockwise from 12 o'clock
    ang = math.degrees(math.atan2(dx, -dy)) % 360.0

    if abs(dist - r) <= w / 2.0:
        return ARC if ang <= ARC_DEG else TRACK
    if dist <= w * 0.42:
        return HUB
    # soft inner shade so the tile is not flat black
    shade = 6 if dist < r else 0
    return (BG[0] + shade, BG[1] + shade, BG[2] + shade)


def render(size):
    rows = []
    for y in range(size):
        row = bytearray()
        for x in range(size):
            acc = [0, 0, 0]
            for sy in range(SS):
                for sx in range(SS):
                    c = px_at(x + (sx + 0.5) / SS, y + (sy + 0.5) / SS, size)
                    acc[0] += c[0]
                    acc[1] += c[1]
                    acc[2] += c[2]
            n = SS * SS
            row += bytes((acc[0] // n, acc[1] // n, acc[2] // n, 255))
        rows.append(bytes(row))
    return rows


def write_png(path, size, rows):
    raw = b"".join(b"\x00" + r for r in rows)

    def chunk(tag, data):
        body = tag + data
        return (
            struct.pack(">I", len(data))
            + body
            + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )
    with open(path, "wb") as fh:
        fh.write(png)


def main():
    os.makedirs(OUT, exist_ok=True)
    for size in SIZES:
        rows = render(size)
        path = os.path.join(OUT, f"icon-{size}.png")
        write_png(path, size, rows)
        print(f"{path} {os.path.getsize(path)} bytes")


if __name__ == "__main__":
    main()
