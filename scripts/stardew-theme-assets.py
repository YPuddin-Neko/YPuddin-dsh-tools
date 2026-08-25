#!/usr/bin/env python3
"""星露谷主题素材生成器。

从本地解包好的游戏 Content 目录裁切主题要用的 UI 贴图,最近邻放大后写进
DSH profile 的 theme-assets/ 目录。游戏原图有版权,仓库只带这份配方;
产物永远只落在本机。用法:

    python3 scripts/stardew-theme-assets.py \
        --content "/path/to/Stardew valley" \
        --out ~/.dsh/profiles/web/theme-assets/stardew

预放大是必须的:浏览器的 border-image 不吃 image-rendering: pixelated,
小图直接平滑缩放会糊;8x 最近邻之后残余的平滑缩放已看不出来。
"""

import argparse
import sys
from pathlib import Path

try:
    from PIL import Image, ImageChops
except ImportError:
    sys.exit("需要 Pillow:python3 -m pip install Pillow")

# (输出名, 图集相对路径, 裁切区域 (x,y,w,h) 或 None=整图, 放大倍数)
CROPS = [
    # 经典菜单木框(drawTextureBox 默认九宫,切 6px → 8x 后 48px)
    ("frame-menu.png", "LooseSprites/Cursors..png", (384, 373, 18, 18), 8),
    # 迷你框(按钮用,切 5px → 8x 后 40px)
    ("frame-mini.png", "LooseSprites/Cursors..png", (384, 396, 15, 15), 8),
    # 悬浮提示框(切 12px → 8x 后 96px)
    ("frame-hover.png", "LooseSprites/hoverBox..png", None, 8),
    # 文本输入框(整条,左右端 8px → 8x 后 64px)
    ("textbox.png", "LooseSprites/textBox..png", None, 8),
    # 信纸羊皮纸(大面板背景;下缘 178 以下是另一枚小贴图)
    ("parchment.png", "LooseSprites/letterBG..png", (0, 0, 320, 178), 4),
    # 标题屏全景(整体背景,弱化使用)
    ("panorama.png", "LooseSprites/stardewPanorama..png", None, 2),
    # 光标三件套:箭头 / 沙漏(等待)/ 手(pointer)
    ("cursor-default.png", "LooseSprites/Cursors..png", (0, 0, 16, 16), 2),
    ("cursor-wait.png", "LooseSprites/Cursors..png", (16, 0, 16, 16), 2),
    ("cursor-pointer.png", "LooseSprites/Cursors..png", (32, 0, 16, 16), 2),
    # 点缀图标:金星(junimo 表底排)
    ("deco-star.png", "Characters/Junimo..png", (0, 112, 16, 16), 4),
    # 羊皮纸内芯(去掉撕边,做整框平铺纹理)
    ("parchment-tile.png", "LooseSprites/letterBG..png", (24, 24, 272, 128), 4),
]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--content", required=True, help="解包好的游戏 Content 目录")
    ap.add_argument("--out", required=True, help="DSH profile 的 theme-assets 目录")
    args = ap.parse_args()
    content = Path(args.content).expanduser()
    out = Path(args.out).expanduser()
    out.mkdir(parents=True, exist_ok=True)

    for name, rel, box, scale in CROPS:
        src = content / rel
        if not src.exists():
            print(f"跳过 {name}:找不到 {src}")
            continue
        img = Image.open(src).convert("RGBA")
        if box is not None:
            x, y, w, h = box
            img = img.crop((x, y, x + w, y + h))
        img = img.resize((img.width * scale, img.height * scale), Image.NEAREST)
        img.save(out / name)
        print(f"{name}: {img.width}x{img.height}")

    # junimo 是白模(游戏内靠染色),乘法染成游戏绿再放大
    junimo_src = content / "Characters/Junimo..png"
    if junimo_src.exists():
        frame = Image.open(junimo_src).convert("RGBA").crop((0, 0, 16, 16))
        tinted = ImageChops.multiply(frame, Image.new("RGBA", frame.size, (90, 190, 100, 255)))
        tinted.putalpha(frame.getchannel("A"))
        tinted = tinted.resize((96, 96), Image.NEAREST)
        tinted.save(out / "deco-junimo.png")
        print("deco-junimo.png: 96x96")

    # 绿加号:有色像素实测 bbox = x2–14 / y412–424(旧配方 x1–13 把右缘描边
    # 切掉了一列,加号不对称);再剥掉游戏自带的灰色投影——按钮上不需要
    cursors_src = content / "LooseSprites/Cursors..png"
    if cursors_src.exists():
        plus = Image.open(cursors_src).convert("RGBA").crop((2, 412, 15, 425))
        pixels = plus.load()
        for y in range(plus.height):
            for x in range(plus.width):
                r, g, b, a = pixels[x, y]
                # 灰影 = 低饱和;图标本体是绿/蓝,通道差值明显
                if a > 0 and max(r, g, b) - min(r, g, b) < 24:
                    pixels[x, y] = (0, 0, 0, 0)
        plus = plus.crop(plus.getbbox())
        plus.resize((plus.width * 5, plus.height * 5), Image.NEAREST).save(out / "deco-plus.png")
        print(f"deco-plus.png: {plus.width * 5}x{plus.height * 5}")

    # 发送箭头:巨型右向木箭头(内容区 x12–55 / y204–243)逆时针转 90° 变向上
    if cursors_src.exists():
        arrow = Image.open(cursors_src).convert("RGBA").crop((12, 204, 56, 244))
        arrow = arrow.transpose(Image.ROTATE_90)
        arrow = arrow.resize((arrow.width * 4, arrow.height * 4), Image.NEAREST)
        arrow.save(out / "deco-send.png")
        print(f"deco-send.png: {arrow.width}x{arrow.height}")

    # 搜索放大镜:光标行 (80,0) 的蓝镜片放大镜,按 alpha bbox 收紧
    if cursors_src.exists():
        mag = Image.open(cursors_src).convert("RGBA").crop((80, 0, 96, 16))
        mag = mag.crop(mag.getbbox())
        mag = mag.resize((mag.width * 5, mag.height * 5), Image.NEAREST)
        mag.save(out / "deco-search.png")
        print(f"deco-search.png: {mag.width}x{mag.height}")

    # 春季草丛:旧版固定 12px 步进的密篱看着太机械——改成「丛+空隙」的
    # 手调散布:三款株型混用、部分镜像,周期拉长到 176px 再平铺,肉眼不见循环。
    # 尾株越界部分回卷到左端,平铺无缝。
    grass_src = content / "TerrainFeatures/grass..png"
    if grass_src.exists():
        sheet = Image.open(grass_src).convert("RGBA")
        width = 176
        # (x, 株型 0-2, 是否镜像) —— 三丛两独株,间隙 12–14px
        placements = [
            (0, 0, False), (11, 1, True), (23, 2, False),
            (58, 1, False),
            (92, 2, True), (103, 0, False), (114, 1, True),
            (150, 2, False), (161, 0, True),
        ]
        strip = Image.new("RGBA", (width, 20), (0, 0, 0, 0))
        for x, i, flip in placements:
            tuft = sheet.crop((i * 22, 0, i * 22 + 22, 20))
            if flip:
                tuft = tuft.transpose(Image.FLIP_LEFT_RIGHT)
            strip.alpha_composite(tuft, (x, 0))
            if x + 22 > width:
                strip.alpha_composite(tuft.crop((width - x, 0, 22, 20)), (0, 0))
        strip = strip.resize((width * 6, 120), Image.NEAREST)
        strip.save(out / "grass-strip.png")
        print(f"grass-strip.png: {strip.width}x{strip.height}")
    print(f"完成 → {out}")


if __name__ == "__main__":
    main()
