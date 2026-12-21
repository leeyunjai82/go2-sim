#!/usr/bin/env python3
"""텍스처 가공 도구 (개발용, 실행 결과는 web/assets/textures 에 저장되어 있음).

  python tools/make_textures.py <원본 폴더>

하는 일
  1. 기존 이미지(asphalt.jpg 등)의 밝기에서 normal map(<이름>_n.jpg) 생성
  2. office_day.jpg 에서 유리창만 매끈한 거칠기 맵(office_r.jpg)과 반사용 외벽(office_glass.jpg) 생성
  3. 원본 폴더의 CC0 재질을 정리해 SURFACES 이름(.jpg, _n.jpg) 로 저장
  4. 하늘 사진(sky.jpg)을 해 방향에 맞게 돌리고 수평선 아래를 지면 색으로 바꿔 sky_photo.jpg 로 저장
  5. 원본 폴더의 CC0 잎 사진(ambientCG LeafSet024)으로 잎 뭉치 leaves.png 합성

원본 폴더 구성
  <asset>_diff.jpg, <asset>_nor.jpg              Poly Haven 1K diffuse / normal(GL)
  Grass004_diff.jpg, Grass004_nor.jpg            ambientCG Grass004 의 Color / NormalGL
  sky.jpg                                        Poly Haven kloofendal_48d_partly_cloudy_puresky (Tonemapped JPG)
  LeafSet024/LeafSet024_1K-JPG_{Color,Opacity}.jpg

필요 패키지: numpy, Pillow
"""
import math
import random
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

OUT = Path(__file__).resolve().parent.parent / 'web' / 'assets' / 'textures'

# 이름: (요철 세기, 잔무늬 제거 반경 px, 출력 가로 px)
NORMALS = {
    'asphalt': (2.6, 0.8, 768),
    'concrete': (1.2, 1.0, 512),
    'grass': (2.4, 0.8, 512),
    'container': (5.0, 2.5, 768),
    'container_door': (3.0, 1.5, 512),
    'wall': (6.0, 3.0, 512),
    'roof': (2.5, 1.5, 512),
    'pallet': (2.5, 1.0, 512),
    'office_day': (2.0, 1.2, 512),
}
# 출력 이름: (Poly Haven 재질, 밝기 배율)
SURFACES = {
    'road': ('clean_asphalt', 1.0),
    'gravel': ('gravel_floor', 0.95),
    'dirt': ('dirt_floor', 0.8),
    'wood': ('wood_planks', 1.15),
    'bark': ('bark_brown_02', 0.95),
    'lawn': ('Grass004', 0.95),
    'floor': ('concrete_floor_worn_001', 1.75),
}


def blur_wrap(im, r):
    """가장자리가 이어지도록 감싸서 흐림 처리"""
    w, h = im.size
    p = 16
    a = np.pad(np.asarray(im), ((p, p), (p, p)), mode='wrap')
    return Image.fromarray(a).filter(ImageFilter.GaussianBlur(r)).crop((p, p, p + w, p + h))


def normal_from(name, strength, radius, width):
    im = Image.open(OUT / f'{name}.jpg').convert('L')
    h = round(im.height * width / im.width)
    im = blur_wrap(im.resize((width, h), Image.LANCZOS), radius * width / 1024)
    z = np.asarray(im, np.float32) / 255
    dx = (np.roll(z, -1, 1) - np.roll(z, 1, 1)) * 0.5 * strength * width / 256
    dy = (np.roll(z, -1, 0) - np.roll(z, 1, 0)) * 0.5 * strength * width / 256
    n = np.dstack([-dx, dy, np.ones_like(z)])  # OpenGL 규약 (+y 위)
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    Image.fromarray(((n * 0.5 + 0.5) * 255).round().astype(np.uint8)).save(OUT / f'{name}_n.jpg', quality=82)


def office_roughness():
    a = np.asarray(Image.open(OUT / 'office_day.jpg').convert('RGB').resize((512, 512), Image.LANCZOS), np.float32)
    lum, blue = a.mean(2), a[..., 2] - a[..., 0]
    glass = (lum < 110) & (blue > 20)
    out = np.zeros((512, 512, 3), np.uint8)
    out[..., 0] = 255
    out[..., 1] = np.where(glass, 14, 215)   # G = roughness
    out[..., 2] = np.where(glass, 235, 0)    # B = metalness (유리창이 하늘을 비추게)
    Image.fromarray(out).save(OUT / 'office_r.jpg', quality=90)
    # 반사용 외벽: 금속성 유리는 바탕색이 곧 반사율이므로 창 색을 밝은 청회색으로 바꾼 사본
    im = Image.open(OUT / 'office_day.jpg').convert('RGB')
    m = Image.fromarray((glass * 255).astype(np.uint8)).resize(im.size, Image.BILINEAR)
    im.paste((148, 164, 176), mask=m)
    im.save(OUT / 'office_glass.jpg', quality=85, optimize=True)


def surfaces(src):
    for name, (asset, gain) in SURFACES.items():
        c = Image.open(src / f'{asset}_diff.jpg').convert('RGB')
        c = c.point(lambda v, g=gain: min(255, round(v * g)))
        c.save(OUT / f'{name}.jpg', quality=78, optimize=True)
        Image.open(src / f'{asset}_nor.jpg').convert('RGB').resize((512, 512), Image.LANCZOS).save(OUT / f'{name}_n.jpg', quality=82)


def sky(src, sun_u=0.906, width=4096):
    """해가 이미지 가로 sun_u 위치(= world.js 의 sunOffset 방향)에 오도록 회전"""
    im = Image.open(src / 'sky.jpg').convert('RGB').resize((width, width // 2), Image.LANCZOS)
    a = 255 * (np.asarray(im, np.float32) / 255) ** 0.85  # 조금 밝게
    h, w = a.shape[:2]
    small = np.asarray(im.resize((256, 128), Image.BOX).filter(ImageFilter.GaussianBlur(3)), np.float32).mean(2)[:60]
    sy, sx = np.unravel_index(small.argmax(), small.shape)
    print('해 고도', round(90 - (sy + 0.5) / 128 * 180), '도')
    a = np.roll(a, round((sun_u - (sx + 0.5) / 256) * w), axis=1)
    hz = h // 2
    haze = np.array([185, 197, 209], np.float32)  # world.js 의 안개 색과 같게
    ground = np.array([104, 103, 92], np.float32)
    t = np.clip((np.arange(hz, h) - hz) / (h * 0.06), 0, 1)[:, None, None]
    a[hz:] = haze * (1 - t) + ground * t
    # 수평선 바로 위는 옅은 연무로 이어 줌
    k = np.clip((np.arange(hz) - (hz - h * 0.03)) / (h * 0.03), 0, 1)[:, None, None] ** 1.5
    a[:hz] = a[:hz] * (1 - k) + haze * k
    Image.fromarray(a.clip(0, 255).astype(np.uint8)).save(OUT / 'sky_photo.jpg', quality=80, optimize=True)
    print('수평선 색 #%02x%02x%02x' % tuple(int(v) for v in haze))


N_LEAF = 420


def leaves(src, size=512, seed=7):
    rng = random.Random(seed)
    d = src / 'LeafSet024'
    col = Image.open(d / 'LeafSet024_1K-JPG_Color.jpg').convert('RGB')
    alp = Image.open(d / 'LeafSet024_1K-JPG_Opacity.jpg').convert('L')
    cell = col.width // 3
    pool = []
    for j in range(2):  # 아래 줄은 벌레 먹은 잎이라 제외
        for i in range(3):
            box = (i * cell, j * cell, (i + 1) * cell, (j + 1) * cell)
            leaf = col.crop(box).convert('RGBA')
            leaf.putalpha(alp.crop(box))
            pool.append(leaf)
    ss = size * 2
    out = Image.new('RGBA', (ss, ss), (0, 0, 0, 0))
    for k in range(N_LEAF):
        r = ss * 0.43 * math.sqrt(rng.random())
        a = rng.random() * 2 * math.pi
        s = round(ss * rng.uniform(0.075, 0.12))
        leaf = pool[rng.randrange(len(pool))].resize((s, s), Image.LANCZOS)
        g = 0.62 + 0.45 * k / N_LEAF + rng.uniform(-0.06, 0.06)   # 뒤쪽 잎일수록 어둡게
        rgb = leaf.convert('RGB').point(lambda v, g=g: min(255, round(v * g)))
        rgb.putalpha(leaf.getchannel('A'))
        rgb = rgb.rotate(-math.degrees(a) - 90 + rng.uniform(-60, 60), expand=True, resample=Image.BICUBIC)
        out.alpha_composite(rgb, (max(0, round(ss / 2 + r * math.cos(a) - rgb.width / 2)), max(0, round(ss / 2 + r * math.sin(a) - rgb.height / 2))))
    out = out.resize((size, size), Image.LANCZOS)
    # 투명한 곳의 색을 평균 잎 색으로 채워 가장자리 검은 테두리 방지
    a = np.asarray(out).copy()
    m = a[..., 3] > 128
    mean = a[m][:, :3].mean(0)
    a[~m, :3] = mean.astype(np.uint8)
    Image.fromarray(a).save(OUT / 'leaves.png', optimize=True)
    print('leaves 덮음 비율', round(float(m.mean()), 2))


def main():
    src = Path(sys.argv[1])
    for name, args in NORMALS.items():
        normal_from(name, *args)
    office_roughness()
    surfaces(src)
    sky(src)
    leaves(src)
    for f in sorted(OUT.glob('*_[nr].jpg')) + [OUT / f'{n}.jpg' for n in SURFACES] + [OUT / 'leaves.png', OUT / 'sky_photo.jpg']:
        print(f'{f.stat().st_size // 1024:5d} KB  {f.name}')


if __name__ == '__main__':
    main()
