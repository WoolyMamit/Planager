"""Paints the two drawings that appear inside the rendered pictures.

  python textures.py <folder>     chart.png and dial.png
"""

import os
import sys

import pictures as p

if __name__ == '__main__':
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)
    p.SCALE = 5.0
    p.picture('tallship', 'chart').save(os.path.join(out, 'chart.png'))
    sh = p.sheet('story', 5)
    p.compass(sh, 'story')
    k = p.SCALE
    im = sh.save(os.path.join(out, 'whole.png'))
    im.crop((round((200 - 92) * k), round((113 - 92) * k), round((200 + 92) * k), round((113 + 92) * k))).save(os.path.join(out, 'dial.png'))
    os.remove(os.path.join(out, 'whole.png'))
