"""The app's icons, from electron/icon.png.

    python art/app_icon.py

Windows takes electron/icon.ico for the taskbar, the Start menu and the system
tray. The full picture turns to mush at 16 to 24 pixels, so the small sizes are
drawn on their own: the four long points of the compass, filling the square,
without the ring. electron/tray.png is the same small picture for the trays of
macOS and Linux.
"""

import os

from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'electron')
NIGHT, LIGHT, DARK = '#070f22', '#f2d493', '#a47c3c'


def small(size, k=16):
    """The compass star alone on its dark square, drawn large and scaled down."""
    n = size * k
    im = Image.new('RGBA', (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, n - 1, n - 1], radius=n * 0.2, fill=NIGHT)
    c, tip, waist = n / 2, n * 0.45, n * 0.115
    for turn in range(4):
        def at(x, y):
            for _ in range(turn):
                x, y = -y, x
            return (c + x, c + y)
        d.polygon([at(0, 0), at(0, -tip), at(waist, -waist)], fill=LIGHT)
        d.polygon([at(0, 0), at(0, -tip), at(-waist, -waist)], fill=DARK)
    return im.resize((size, size), Image.LANCZOS)


def main():
    full = Image.open(os.path.join(OUT, 'icon.png')).convert('RGBA')
    sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
    images = [small(s) if s <= 32 else full.resize((s, s), Image.LANCZOS) for s in sizes]
    images[-1].save(os.path.join(OUT, 'icon.ico'), sizes=[(s, s) for s in sizes], append_images=images[:-1])
    small(32).save(os.path.join(OUT, 'tray.png'))


if __name__ == '__main__':
    main()
