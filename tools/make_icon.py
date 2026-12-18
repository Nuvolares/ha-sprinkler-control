"""Draw the Sprinkler Control brand icon (flat style like the other Nuvolares icons).

Run: uv run --with pillow python tools/make_icon.py
Writes custom_components/sprinkler_control/brand/icon.png (256) and icon@2x.png (512).
"""
import math
from pathlib import Path

from PIL import Image, ImageDraw

S = 2048  # draw big, scale down for smooth edges
OUT = Path(__file__).resolve().parent.parent / "custom_components" / "sprinkler_control" / "brand"


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))


def vgrad(size, top, bottom):
    w, h = size
    g = Image.new("RGBA", size)
    d = ImageDraw.Draw(g)
    for y in range(h):
        d.line([(0, y), (w, y)], fill=lerp(top, bottom, y / max(1, h - 1)))
    return g


def paste_shape(base, mask_draw_fn, fill_img):
    mask = Image.new("L", base.size, 0)
    mask_draw_fn(ImageDraw.Draw(mask))
    base.paste(fill_img, (0, 0), mask)


img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
cx = S // 2

# --- lawn: a soft green hill
lawn = vgrad((S, S), (88, 214, 141, 255), (39, 174, 96, 255))
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).ellipse([int(S * 0.06), int(S * 0.74), int(S * 0.94), int(S * 1.10)], fill=255)
ImageDraw.Draw(mask).rectangle([0, int(S * 0.92), S, S], fill=0)
img.paste(lawn, (0, 0), mask)
# grass blades along the hill
d = ImageDraw.Draw(img)
blade = (30, 150, 80, 255)
for x, h in [(0.22, 0.05), (0.29, 0.07), (0.71, 0.07), (0.78, 0.05)]:
    bx = S * x
    base_y = S * 0.80
    d.polygon([(bx - S * 0.016, base_y), (bx + S * 0.016, base_y), (bx + S * 0.004, base_y - S * h)], fill=blade)

# --- water: smooth spray arcs (thick round-capped strokes) ending in drops
WATER_A, WATER_B = (140, 205, 255, 255), (47, 127, 214, 255)
nozzle = (cx, S * 0.50)


def stroke(dd, pts, width, c0, c1):
    """Polyline with a colour gradient along it and round joints/caps."""
    for i in range(len(pts) - 1):
        col = lerp(c0, c1, i / (len(pts) - 1))
        dd.line([pts[i], pts[i + 1]], fill=col, width=int(width))
        r = width / 2
        dd.ellipse([pts[i + 1][0] - r, pts[i + 1][1] - r, pts[i + 1][0] + r, pts[i + 1][1] + r], fill=col)


def arc(side, reach, lift, t0=0.0, t1=1.0, n=80):
    pts = []
    for i in range(n + 1):
        t = t0 + (t1 - t0) * i / n
        pts.append((nozzle[0] + side * S * reach * t, nozzle[1] - S * lift * 4 * t * (1 - t) + S * 0.10 * t * t))
    return pts


for side in (-1, 1):
    # outer long arc and inner short arc, each split in dashes like a spray
    for reach, lift, w, dashes in ((0.40, 0.26, 0.044, ((0.10, 0.44), (0.54, 0.76), (0.85, 0.94))),
                                   (0.22, 0.20, 0.036, ((0.22, 0.58), (0.70, 0.86)))):
        for t0, t1 in dashes:
            stroke(d, arc(side, reach, lift, t0, t1), S * w, lerp(WATER_A, WATER_B, t0), lerp(WATER_A, WATER_B, t1))
# centre jet
stroke(d, [(cx, nozzle[1] - S * 0.07), (cx, nozzle[1] - S * 0.22)], S * 0.044, WATER_B, WATER_A)
for y, r in ((0.29, 0.024), (0.345, 0.017)):
    d.ellipse([cx - S * r, nozzle[1] - S * y - S * r, cx + S * r, nozzle[1] - S * y + S * r], fill=WATER_A)

# --- sprinkler head (same dark navy as the Family Calendar rings)
NAVY, NAVY_HI = (59, 53, 82, 255), (88, 82, 115, 255)
body_w, body_top, body_bot = S * 0.13, S * 0.56, S * 0.80
d.rounded_rectangle([cx - body_w / 2, body_top, cx + body_w / 2, body_bot], radius=S * 0.03, fill=NAVY)
d.rounded_rectangle([cx - body_w / 2 + S * 0.02, body_top + S * 0.03, cx - body_w / 2 + S * 0.045, body_bot - S * 0.05],
                    radius=S * 0.012, fill=NAVY_HI)
cap_w = S * 0.20
d.rounded_rectangle([cx - cap_w / 2, S * 0.515, cx + cap_w / 2, S * 0.585], radius=S * 0.03, fill=NAVY)
d.ellipse([cx - S * 0.035, S * 0.475, cx + S * 0.035, S * 0.545], fill=(47, 127, 214, 255))   # nozzle
# base collar sitting in the lawn
d.rounded_rectangle([cx - S * 0.12, S * 0.78, cx + S * 0.12, S * 0.84], radius=S * 0.03, fill=(45, 40, 66, 255))

OUT.mkdir(parents=True, exist_ok=True)
for size, name in ((256, "icon.png"), (512, "icon@2x.png")):
    img.resize((size, size), Image.LANCZOS).save(OUT / name, optimize=True)
print("wrote", OUT)
