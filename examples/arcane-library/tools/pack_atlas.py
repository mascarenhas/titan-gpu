#!/usr/bin/env python3
"""Reproducible CC0 atlas packer for the isometric dungeon example.

Reads the Kenney "Isometric Dungeon" and "Isometric Library" packs (CC0 1.0), keeps the sprites
`src/dungeon/level.titan` uses (plus wall corners, joint columns and the explorer's 8 x 11
frames), and writes ONE Titan source module, `src/dungeon/atlas_data.titan`,
that holds the whole atlas: the exact same source then runs natively and in the browser, with no
file system and no image decoder at run time.

Pipeline (deterministic for a given Pillow version and source pack):

1. Every source image is a 256 x 512 canvas whose ground point (the middle of the floor tile's top
   face) is at (128, 428); characters stand with their soles at (128, 452). Each sprite is trimmed
   to its alpha bounding box (rounded out to even pixels), scaled by 1/2 with Pillow's
   premultiplied Lanczos resize, and premultiplied (the atlas is premultiplied RGBA).
2. Sprites are shelf-packed into a fixed-width atlas with every rectangle on an 8-pixel grid and
   at least 8 transparent pixels between sprites, so that the 1/2 and 1/4 levels the example builds
   on the GPU (a hand-made mip chain) keep 2-pixel gutters.
3. The atlas is quantized to one 256-entry premultiplied RGBA palette (libimagequant, no
   dithering; index 0 is transparent), the index bytes are compressed with raw DEFLATE (zlib,
   level 9; `dungeon.inflate` is the matching pure-Titan decoder) and stored as base64 chunks of
   at most 16000 characters each.

Usage:  tools/pack_atlas.py [--dungeon DIR] [--library DIR] [--out src/dungeon/atlas_data.titan]
                            [--preview build/atlas-preview.png]
"""
import argparse
import base64
import hashlib
import json
import os
import sys
import zlib

from PIL import Image

HOME = os.path.expanduser("~")
DEFAULT_DUNGEON = os.path.join(HOME, "Downloads", "kenney_isometricDungeon")
DEFAULT_LIBRARY = os.path.join(HOME, "Downloads", "kenney_isometricLibrary")

GROUND_X, GROUND_Y = 128, 428      # tile pivot in the 256 x 512 source canvas
FEET_Y = 452                       # character pivot (soles)
ATLAS_WIDTH = 1024
GRID = 8                           # rectangle alignment (keeps level 2 = 1/4 exact)
GUTTER = 8                         # transparent pixels between sprites
CHUNK = 16000                      # base64 characters per Titan string literal

# Sprites every level needs whatever its contents: wall corners and joint columns.
FIXED = ["stoneWallCorner_N", "stoneWallCorner_S", "stoneWallColumn_N", "stoneWallColumn_E", "stoneWallColumn_S",
         "stoneWallColumn_W"]
OPENINGS = {"arch": "stoneWallArchway", "door": "wallDoorway", "gate": "stoneWallGateOpen"}
DIRECTIONS = 8
RUN_FRAMES = 10


def level_text(path):
    src = open(path).read()
    a = src.index("[[")
    b = src.index("]]", a)
    return src[a + 2:b]


def level_sprites(path):
    """The tile sprites `src/dungeon/level.titan` uses, in first-use order: region floors, back
    walls (E, S) and front walls (N, W), openings, props and pillars, then FIXED."""
    names = []

    def add(n):
        if n not in names:
            names.append(n)
    for line in level_text(path).splitlines():
        t = line.split()
        if not t or t[0].startswith("#"):
            continue
        if t[0] == "region":
            for f in t[2].split(","):
                add(f.split("*")[0])
            for o in "ES":
                add("%s_%s" % (t[3], o))
            for o in "NW":
                add("%s_%s" % (t[4], o))
        elif t[0] == "open":
            add("%s_%s" % (OPENINGS[t[1]], t[4]))
        elif t[0] in ("prop", "pillar"):
            add(t[1])
    for n in FIXED:
        add(n)
    return names


def catalog(dungeon, library, level):
    entries = []
    for name in level_sprites(level):
        path = os.path.join(dungeon, "Isometric", name + ".png")
        if not os.path.exists(path):
            path = os.path.join(library, "Isometric", name + ".png")
        if not os.path.exists(path):
            raise SystemExit("level sprite %s is in neither pack" % name)
        entries.append((name, path, GROUND_Y))
    for d in range(DIRECTIONS):
        frames = ["Idle0"] + ["Run%d" % i for i in range(RUN_FRAMES)]
        for f in frames:
            name = "Male_%d_%s" % (d, f)
            entries.append((name, os.path.join(dungeon, "Characters", "Male", name + ".png"), FEET_Y))
    return entries


def premultiply(im):
    px = im.load()
    w, h = im.size
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a == 0:
                px[x, y] = (0, 0, 0, 0)
            elif a < 255:
                px[x, y] = ((r * a + 127) // 255, (g * a + 127) // 255, (b * a + 127) // 255, a)
    return im


def load_sprite(path, pivot_y):
    im = Image.open(path).convert("RGBA")
    if im.size != (256, 512):
        raise SystemExit("%s: expected a 256 x 512 canvas, got %s" % (path, im.size))
    bbox = im.getbbox()
    if bbox is None:
        raise SystemExit("%s: empty image" % path)
    x0, y0, x1, y1 = bbox
    x0 -= x0 % 2
    y0 -= y0 % 2
    x1 += x1 % 2
    y1 += y1 % 2
    crop = im.crop((x0, y0, x1, y1))
    half = crop.resize(((x1 - x0) // 2, (y1 - y0) // 2), Image.LANCZOS)
    return premultiply(half), (x0 - GROUND_X) // 2, (y0 - pivot_y) // 2


def round_up(n, m):
    return (n + m - 1) // m * m


def pack(sprites):
    """Shelf packing, tallest first. Returns rectangles keyed by sprite index and the height."""
    order = sorted(range(len(sprites)), key=lambda i: (-sprites[i][0].size[1], -sprites[i][0].size[0], i))
    rects = {}
    x, y, shelf = GUTTER, GUTTER, 0
    for i in order:
        w, h = sprites[i][0].size
        cw, ch = round_up(w + GUTTER, GRID), round_up(h + GUTTER, GRID)
        if x + cw > ATLAS_WIDTH:
            x, y, shelf = GUTTER, y + shelf, 0
        rects[i] = (x, y)
        x += cw
        shelf = max(shelf, ch)
    return rects, round_up(y + shelf, GRID)


def deflate(data):
    """Raw DEFLATE (RFC 1951, no zlib header), level 9; `dungeon.inflate` decodes it."""
    c = zlib.compressobj(9, zlib.DEFLATED, -15, 9)
    return c.compress(data) + c.flush()


def titan_name(name):
    return name


def emit(path, width, height, palette, chunks, sprites, digest):
    lines = []
    w = lines.append
    w("-- GENERATED by tools/pack_atlas.py from the Kenney Isometric Dungeon and Isometric Library")
    w("-- packs (CC0 1.0, www.kenney.nl; see assets/LICENSE-ASSETS.txt). Do not edit by hand.")
    w("-- Atlas index data SHA-256: %s" % digest)
    w("")
    w("--- Atlas width in pixels (level 0).")
    w("const WIDTH: integer = %d" % width)
    w("--- Atlas height in pixels (level 0).")
    w("const HEIGHT: integer = %d" % height)
    w("")
    w("--- 256 premultiplied RGBA palette entries (1024 bytes), base64.")
    w("const PALETTE: string = \"%s\"" % base64.b64encode(palette).decode("ascii"))
    w("")
    w("--- The atlas's palette indices, row 0 first, raw DEFLATE (see `dungeon.inflate`), base64 in chunks.")
    w("const DATA: const {string} = {")
    for c in chunks:
        w("  \"%s\"," % c)
    w("}")
    w("")
    w("--- Sprite names, in id order (id = position in this Array).")
    w("const NAMES: const {string} = {")
    for i in range(0, len(sprites), 4):
        w("  " + " ".join("\"%s\"," % s["name"] for s in sprites[i:i + 4]))
    w("}")
    w("")
    w("--- Per sprite, 6 integers: atlas x, y, width, height (pixels), then the offset of its top-left")
    w("-- corner from its pivot (the ground point of its tile, or a character's soles).")
    w("const RECTS: const {integer} = {")
    for s in sprites:
        w("  %d, %d, %d, %d, %d, %d, -- %s" % (s["x"], s["y"], s["w"], s["h"], s["ox"], s["oy"], s["name"]))
    w("}")
    with open(path, "w", newline="\n") as f:
        f.write("\n".join(lines) + "\n")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    ap.add_argument("--dungeon", default=DEFAULT_DUNGEON)
    ap.add_argument("--library", default=DEFAULT_LIBRARY)
    ap.add_argument("--level", default=os.path.join(here, "src", "dungeon", "level.titan"))
    ap.add_argument("--out", default=os.path.join(here, "src", "dungeon", "atlas_data.titan"))
    ap.add_argument("--manifest", default=os.path.join(here, "assets", "atlas-manifest.json"))
    ap.add_argument("--preview", default=os.path.join(here, "build", "atlas-preview.png"))
    args = ap.parse_args()

    entries = catalog(args.dungeon, args.library, args.level)
    sprites = [load_sprite(p, pivot) for _, p, pivot in entries]
    rects, height = pack(sprites)
    if height > 4096:
        raise SystemExit("atlas too tall: %d" % height)
    atlas = Image.new("RGBA", (ATLAS_WIDTH, height), (0, 0, 0, 0))
    table = []
    for i, (name, path, _) in enumerate(entries):
        im, ox, oy = sprites[i]
        x, y = rects[i]
        atlas.paste(im, (x, y))
        table.append({"name": name, "x": x, "y": y, "w": im.size[0], "h": im.size[1], "ox": ox, "oy": oy,
                      "source": os.path.relpath(path, os.path.dirname(os.path.dirname(path)) + "/..")})

    # Quantize: libimagequant on premultiplied RGBA, no dithering; force index 0 = transparent.
    q = atlas.quantize(colors=256, method=Image.Quantize.LIBIMAGEQUANT, dither=Image.Dither.NONE)
    pal = q.getpalette(rawmode="RGBA")[:1024]
    pal += [0] * (1024 - len(pal))
    idx = bytearray(q.tobytes())
    entries_rgba = [tuple(pal[4 * k:4 * k + 4]) for k in range(256)]
    transparent = [k for k, c in enumerate(entries_rgba) if c[3] == 0]
    t = transparent[0] if transparent else None
    if t is None:
        raise SystemExit("quantizer kept no transparent entry")
    if t != 0:
        swap = {0: t, t: 0}
        idx = bytearray(swap.get(v, v) for v in idx)
        entries_rgba[0], entries_rgba[t] = entries_rgba[t], entries_rgba[0]
    # Make every fully transparent entry exactly (0,0,0,0) and premultiplied-valid.
    fixed = []
    for (r, g, b, a) in entries_rgba:
        if a == 0:
            fixed.append((0, 0, 0, 0))
        else:
            fixed.append((min(r, a), min(g, a), min(b, a), a))
    palette = bytes(c for e in fixed for c in e)
    # Pixels whose alpha is 0 in the source atlas must stay index 0 (clean gutters).
    alpha = atlas.split()[3].tobytes()
    for k in range(len(idx)):
        if alpha[k] == 0:
            idx[k] = 0
        elif fixed[idx[k]][3] == 0:
            idx[k] = 0
    idx = bytes(idx)
    blob = deflate(idx)
    if zlib.decompress(blob, -15) != idx:
        raise SystemExit("DEFLATE round trip failed")
    b64 = base64.b64encode(blob).decode("ascii")
    chunks = [b64[i:i + CHUNK] for i in range(0, len(b64), CHUNK)]
    digest = hashlib.sha256(idx).hexdigest()

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    emit(args.out, ATLAS_WIDTH, height, palette, chunks, table, digest)
    os.makedirs(os.path.dirname(args.manifest), exist_ok=True)
    with open(args.manifest, "w", newline="\n") as f:
        json.dump({"width": ATLAS_WIDTH, "height": height, "scale": 0.5, "pivot": [GROUND_X, GROUND_Y],
                   "feet_y": FEET_Y, "index_sha256": digest, "deflate_bytes": len(blob), "base64_chars": len(b64),
                   "sprites": table}, f, indent=1)
        f.write("\n")
    if args.preview:
        os.makedirs(os.path.dirname(args.preview), exist_ok=True)
        dec = Image.frombytes("P", (ATLAS_WIDTH, height), idx)
        rgba = Image.new("RGBA", dec.size)
        rgba.putdata([fixed[v] for v in idx])
        rgba.save(args.preview)
    print("atlas %dx%d, %d sprites, %d colors, index %d B -> DEFLATE %d B -> base64 %d chars (%d chunks); out %s"
          % (ATLAS_WIDTH, height, len(table), 256, len(idx), len(blob), len(b64), len(chunks), args.out))


if __name__ == "__main__":
    sys.exit(main())
