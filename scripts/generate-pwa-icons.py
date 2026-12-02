#!/usr/bin/env python3
"""
Generate the PWA / home-screen icons from the OFFICIAL Nexai Digital scorpion
logo already in the repository (no other artwork is used):

  src/app/icon.png                 512x512 official app mark (scorpion on navy, rounded corners)
  public/brand/nexai-mark-large.png  official scorpion emblem on a transparent background

Outputs (square, full-bleed dark navy, electric-blue scorpion):
  public/icons/icon-192.png, icon-512.png          purpose "any"
  public/icons/maskable-192.png, maskable-512.png  purpose "maskable" (emblem inside the 80% safe zone)
  public/icons/apple-touch-icon.png                180x180, opaque (iOS adds its own rounding)
  src/app/apple-icon.png                           180x180, Next.js apple-touch-icon convention

Usage: python3 scripts/generate-pwa-icons.py   (needs Pillow)
"""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OFFICIAL_ICON = ROOT / "src/app/icon.png"
OFFICIAL_MARK = ROOT / "public/brand/nexai-mark-large.png"
OUT = ROOT / "public/icons"


def navy_background(size: int, reference: Image.Image) -> Image.Image:
    """Vertical navy gradient sampled from the official icon's own background (left edge)."""
    ref = reference.convert("RGBA")
    h = ref.height
    bg = Image.new("RGBA", (size, size))
    px = bg.load()
    for y in range(size):
        ry = min(max(int(y / size * h), 48), h - 48)  # stay clear of the rounded corners
        colour = ref.getpixel((24, ry))
        for x in range(size):
            px[x, y] = colour
    return bg


def full_bleed(official: Image.Image) -> Image.Image:
    """The official 512 icon with its transparent rounded corners filled with the same navy."""
    bg = navy_background(512, official)
    bg.alpha_composite(official.convert("RGBA"))
    return bg.convert("RGB")


def maskable(official: Image.Image, mark: Image.Image) -> Image.Image:
    """Official emblem centred at 62.5% height, well inside the maskable 80% safe circle."""
    size = 512
    bg = navy_background(size, official)
    target_h = int(size * 0.625)
    scale = target_h / mark.height
    emblem = mark.convert("RGBA").resize((round(mark.width * scale), target_h), Image.LANCZOS)
    bg.alpha_composite(emblem, ((size - emblem.width) // 2, (size - emblem.height) // 2))
    return bg.convert("RGB")


def main() -> None:
    if not OFFICIAL_ICON.exists() or not OFFICIAL_MARK.exists():
        raise SystemExit("Official Nexai logo files are missing; not generating substitutes.")
    official = Image.open(OFFICIAL_ICON)
    mark = Image.open(OFFICIAL_MARK)
    OUT.mkdir(parents=True, exist_ok=True)

    any512 = full_bleed(official)
    any512.save(OUT / "icon-512.png", optimize=True)
    any512.resize((192, 192), Image.LANCZOS).save(OUT / "icon-192.png", optimize=True)

    mask512 = maskable(official, mark)
    mask512.save(OUT / "maskable-512.png", optimize=True)
    mask512.resize((192, 192), Image.LANCZOS).save(OUT / "maskable-192.png", optimize=True)

    apple = any512.resize((180, 180), Image.LANCZOS)
    apple.save(OUT / "apple-touch-icon.png", optimize=True)
    apple.save(ROOT / "src/app/apple-icon.png", optimize=True)
    print("Icons written to", OUT)


if __name__ == "__main__":
    main()
