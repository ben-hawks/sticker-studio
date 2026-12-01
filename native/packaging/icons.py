"""Make icon.ico (Windows) and icon.icns (macOS) from the app's 512px PNG. usage: icons.py src.png outdir"""
import sys
from PIL import Image
src, out = sys.argv[1], sys.argv[2]
im = Image.open(src).convert('RGBA')
im.save(f'{out}/icon.ico', sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
im.save(f'{out}/icon.icns')
