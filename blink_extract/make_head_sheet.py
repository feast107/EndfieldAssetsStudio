from PIL import Image, ImageDraw, ImageFont
import os

os.chdir(r'D:\Shared\WorkSpace\Workbuddy\EndfieldAssets\EndfieldAssetsCloned\blink_extract\shots')

items = [
    ('head_neutral.png',      'FaceAngle = 0,0   neutral'),
    ('head_yaw_pos.png',      'FaceAngleX = +25   turn right'),
    ('head_yaw_neg.png',      'FaceAngleX = -25   turn left'),
    ('head_pitch_neg.png',    'FaceAngleY = -25   look down'),
    ('head_pitch_pos.png',    'FaceAngleY = +25   look up'),
]
box = (290, 150, 820, 560)
crops = [(Image.open(f).convert('RGB').crop(box), lab) for f, lab in items]

w, h = crops[0][0].size
pad, lab_h = 10, 34
cols, rows = 3, 2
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
    d.text((x + 8, y + h + 8), lab, fill=(235, 240, 246), font=font)

sheet.save('head_axes_sheet.png')
print('saved head_axes_sheet.png', sheet.size)
