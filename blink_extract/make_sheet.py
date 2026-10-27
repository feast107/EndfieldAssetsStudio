from PIL import Image, ImageDraw, ImageFont
import os

os.chdir(r'D:\Shared\WorkSpace\Workbuddy\EndfieldAssets\EndfieldAssetsCloned\blink_extract\shots')

items = [
    ('v2_open.png',  't = 0.00s   open'),
    ('v2_t100.png',  't = 0.10s   closing'),
    ('v2_t130.png',  't = 0.13s   half closed'),
    ('v2_t200.png',  't = 0.20s   fully closed'),
]
box = (360, 325, 965, 560)
crops = [(Image.open(f).convert('RGB').crop(box), lab) for f, lab in items]

w, h = crops[0][0].size
pad, lab_h = 10, 34
cols, rows = 2, 2
sheet = Image.new('RGB', (w * cols + pad * (cols + 1), (h + lab_h) * rows + pad * (rows + 1)), (22, 24, 28))
d = ImageDraw.Draw(sheet)
try:
    font = ImageFont.load_default(size=20)
except TypeError:
    font = ImageFont.load_default()

for i, (c, lab) in enumerate(crops):
    cx, cy = i % cols, i // cols
    x = pad + cx * (w + pad)
    y = pad + cy * (h + lab_h + pad)
    sheet.paste(c, (x, y))
    d.text((x + 10, y + h + 8), lab, fill=(235, 240, 246), font=font)

sheet.save('blink_sheet.png')
print('saved blink_sheet.png', sheet.size)
