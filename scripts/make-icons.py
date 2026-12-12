"""Erzeugt die Extension-Icons (rotes Rundquadrat mit Play-Symbol und zwei Punkten)."""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "extension" / "icons"
RED, WHITE = (229, 72, 77, 255), (255, 255, 255, 255)

def draw(size: int) -> Image.Image:
    s = 8  # Supersampling für glatte Kanten
    n = size * s
    img = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, n - 1, n - 1], radius=n * 0.22, fill=RED)
    # Play-Dreieck
    d.polygon([(n * 0.36, n * 0.26), (n * 0.36, n * 0.66), (n * 0.70, n * 0.46)], fill=WHITE)
    # zwei "Zuschauer"-Punkte
    r = n * 0.07
    for cx in (n * 0.38, n * 0.62):
        d.ellipse([cx - r, n * 0.80 - r, cx + r, n * 0.80 + r], fill=WHITE)
    return img.resize((size, size), Image.LANCZOS)

for size in (16, 48, 128):
    draw(size).save(OUT / f"icon{size}.png")
print("Icons geschrieben nach", OUT)
