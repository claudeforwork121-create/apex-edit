"""Generates build/icon.png (1024) and build/icon.ico (multi-size) for the app + installer."""
from PIL import Image, ImageDraw, ImageFilter
import os, sys

out = os.path.join(os.path.dirname(__file__), "..", "build")
os.makedirs(out, exist_ok=True)
S = 1024

def lerp(a, b, t): return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))

# Diagonal gradient background, blue → violet.
bg = Image.new("RGB", (S, S))
px = bg.load()
c0, c1 = (46, 110, 255), (138, 86, 201)
for y in range(S):
    for x in range(S):
        px[x, y] = lerp(c0, c1, (x + y) / (2 * S))

mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([40, 40, S - 40, S - 40], radius=220, fill=255)
icon = Image.new("RGBA", (S, S), (0, 0, 0, 0))
icon.paste(bg, (0, 0), mask)

d = ImageDraw.Draw(icon)
# Stylised "A" built from a film-strip apex + play triangle.
apex = [(S * 0.5, S * 0.2), (S * 0.79, S * 0.78), (S * 0.65, S * 0.78), (S * 0.5, S * 0.45), (S * 0.35, S * 0.78), (S * 0.21, S * 0.78)]
shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
ImageDraw.Draw(shadow).polygon([(x + 10, y + 16) for x, y in apex], fill=(0, 0, 0, 110))
shadow = shadow.filter(ImageFilter.GaussianBlur(18))
icon = Image.alpha_composite(icon, shadow)
d = ImageDraw.Draw(icon)
d.polygon(apex, fill=(255, 255, 255, 255))
# Play triangle in the crossbar.
d.polygon([(S * 0.45, S * 0.6), (S * 0.45, S * 0.74), (S * 0.57, S * 0.67)], fill=(255, 255, 255, 255))

icon.save(os.path.join(out, "icon.png"))
icon.save(os.path.join(out, "icon.ico"), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print("icon written")
