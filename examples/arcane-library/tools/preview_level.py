#!/usr/bin/env python3
"""Development preview: draws `src/dungeon/level.titan` from the packed atlas with the same wall,
corner and depth rules as `dungeon.map`, unlit, so layout and sprite alignment can be checked in
seconds without a Titan build. Not used by the example at run time.

Usage: tools/preview_level.py [--out build/level-preview.png] [--explorer X,Y,DIR]
"""
import argparse
import json
import os

from PIL import Image

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HALF_W, HALF_H = 64, 32          # half diamond, atlas level-0 pixels


def parse(path):
    src = open(path).read()
    text = src[src.index("[[") + 2:src.index("]]")]
    lv = {"regions": {}, "rooms": [], "open": {}, "props": [], "lights": [], "spawn": (0, 0)}
    for line in text.splitlines():
        t = line.split()
        if not t or t[0].startswith("#"):
            continue
        k = t[0]
        if k == "size":
            lv["w"], lv["h"] = int(t[1]), int(t[2])
        elif k == "region":
            floors = []
            for f in t[2].split(","):
                n, _, wgt = f.partition("*")
                floors += [n] * int(wgt or 1)
            lv["regions"][t[1]] = {"floors": floors, "back": t[3], "front": t[4]}
        elif k == "room":
            lv["rooms"].append((t[1], int(t[2]), int(t[3]), int(t[4]), int(t[5])))
        elif k == "open":
            lv["open"][(int(t[2]), int(t[3]), t[4])] = t[1]
        elif k in ("prop", "pillar"):
            lv["props"].append({"sprite": t[1], "x": int(t[2]), "y": int(t[3]), "flags": set(t[4:]) | ({"solid", "tall"} if k == "pillar" else set())})
        elif k == "light":
            lv["lights"].append(tuple(float(v) for v in t[1:]))
        elif k == "spawn":
            lv["spawn"] = (float(t[1]), float(t[2]))
    return lv


def cell_hash(x, y):
    h = (x * 73856093) ^ (y * 19349663)
    h = (h ^ (h >> 13)) * 0x5bd1e995 & 0xFFFFFFFF
    return h ^ (h >> 15)


OPEN = {"arch": "stoneWallArchway", "door": "wallDoorway", "gate": "stoneWallGateOpen"}
STONE = ("stoneWall", "stoneWallAged")


def build(lv):
    W, H = lv["w"], lv["h"]
    grid = [[None] * W for _ in range(H)]
    for name, x0, y0, x1, y1 in lv["rooms"]:
        for y in range(y0, y1 + 1):
            for x in range(x0, x1 + 1):
                grid[y][x] = name

    def region(x, y):
        if 0 <= x < W and 0 <= y < H:
            return grid[y][x]
        return None
    floors, uprights = [], []
    for y in range(H):
        for x in range(W):
            r = region(x, y)
            if r is None:
                continue
            reg = lv["regions"][r]
            floors.append((x + y, reg["floors"][cell_hash(x, y) % len(reg["floors"])], x, y))
            sides = {}
            if region(x, y - 1) != r:
                sides["S"] = reg["back"]
            if region(x - 1, y) != r:
                sides["E"] = reg["back"]
            if region(x, y + 1) is None:
                sides["N"] = reg["front"]
            if region(x + 1, y) is None:
                sides["W"] = reg["front"]
            opened = {s: OPEN[lv["open"][(x, y, s)]] for s in sides if (x, y, s) in lv["open"]}
            def plain(s):
                return s in sides and s not in opened and sides[s] in STONE
            pieces = []
            closed_se = "S" in sides and "S" not in opened and "E" in sides and "E" not in opened
            if closed_se:
                pieces.append(("stoneWallCorner_S", -0.5))
                done = {"S", "E"}
            else:
                done = set()
            if plain("N") and plain("W"):
                pieces.append(("stoneWallCorner_N", 0.5))
                done |= {"N", "W"}
            for s in "SENW":
                if s in sides and s not in done:
                    fam = opened.get(s, sides[s])
                    if fam in STONE and cell_hash(x, y) % 3 == 0 and s not in opened:
                        fam = "stoneWallAged"
                    pieces.append(("%s_%s" % (fam, s), -0.5 if s in "SE" else 0.5))
            if "E" in sides and "N" in sides:
                pieces.append(("stoneWallColumn_E", 0.0))
            if "S" in sides and "W" in sides:
                pieces.append(("stoneWallColumn_W", 0.0))
            if "S" in sides and "E" in sides and not closed_se:
                pieces.append(("stoneWallColumn_S", -1.0))
            for spr, dk in pieces:
                uprights.append((x + y + dk, spr, x, y))
    flats = []
    for p in lv["props"]:
        if p["sprite"].startswith("floorCarpet"):
            flats.append((p["x"] + p["y"], p["sprite"], p["x"], p["y"]))
        else:
            uprights.append((p["x"] + p["y"], p["sprite"], p["x"], p["y"]))
    floors.sort(key=lambda e: e[0])
    flats.sort(key=lambda e: e[0])
    uprights.sort(key=lambda e: e[0])
    return floors + flats, uprights


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--level", default=os.path.join(HERE, "src", "dungeon", "level.titan"))
    ap.add_argument("--out", default=os.path.join(HERE, "build", "level-preview.png"))
    ap.add_argument("--explorer", default=None)
    args = ap.parse_args()
    lv = parse(args.level)
    man = json.load(open(os.path.join(HERE, "assets", "atlas-manifest.json")))
    atlas = Image.open(os.path.join(HERE, "build", "atlas-preview.png")).convert("RGBA")
    spr = {s["name"]: s for s in man["sprites"]}
    cache = {}

    def sprite(name):
        if name not in cache:
            s = spr[name]
            im = atlas.crop((s["x"], s["y"], s["x"] + s["w"], s["y"] + s["h"]))
            px = im.load()
            for j in range(im.size[1]):
                for i in range(im.size[0]):
                    r, g, b, a = px[i, j]
                    if 0 < a < 255:
                        px[i, j] = (min(255, r * 255 // a), min(255, g * 255 // a), min(255, b * 255 // a), a)
            cache[name] = (im, s["ox"], s["oy"])
        return cache[name]
    W, H = lv["w"], lv["h"]
    ox, oy = H * HALF_W + 40, 160
    canvas = Image.new("RGBA", ((W + H) * HALF_W + 80, (W + H) * HALF_H + 260), (16, 16, 22, 255))
    floor, up = build(lv)
    items = list(up)
    if args.explorer:
        ex, ey, d = args.explorer.split(",")
        items.append((float(ex) + float(ey), "Male_%s_Idle0" % d, float(ex), float(ey)))
        items.sort(key=lambda e: e[0])
    for _, name, x, y in floor + items:
        im, sx, sy = sprite(name)
        px = ox + (x - y) * HALF_W + sx
        py = oy + (x + y) * HALF_H + sy
        canvas.alpha_composite(im, (int(round(px)), int(round(py))))
    canvas.save(args.out)
    print("preview %s: %d floor items, %d uprights" % (args.out, len(floor), len(items)))


if __name__ == "__main__":
    main()
