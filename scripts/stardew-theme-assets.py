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
    from PIL import Image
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

    # 手绘像素图标(游戏调色盘:描边 #44121C / 木深 #5B2B2A / 橙 #E08914 / 高光 #FFC96E)
    # ——三滑杆(视图选项)、面板(收起侧边栏);游戏图集里没有透明底的
    # 现成款,页签里的都烙死在不透明底上抠不出来
    OUTLINE, WOOD, ORANGE, LIGHT = (68, 18, 28, 255), (91, 43, 42, 255), (224, 137, 20, 255), (255, 201, 110, 255)

    def draw_icon(name, painter):
        img = Image.new("RGBA", (16, 16), (0, 0, 0, 0))
        painter(img.load())
        img.resize((80, 80), Image.NEAREST).save(out / name)
        print(f"{name}: 80x80")

    def rect(px, x0, y0, x1, y1, c):
        for yy in range(y0, y1 + 1):
            for xx in range(x0, x1 + 1):
                px[xx, yy] = c

    def sliders(px):
        for y, kx in ((1, 4), (6, 10), (11, 6)):
            rect(px, 0, y + 1, 15, y + 2, WOOD)
            rect(px, kx, y, kx + 3, y + 3, OUTLINE)
            rect(px, kx + 1, y + 1, kx + 2, y + 2, ORANGE)
            px[kx + 1, y + 1] = LIGHT

    def panel(px):
        rect(px, 1, 2, 14, 13, OUTLINE)
        rect(px, 2, 3, 13, 12, (255, 210, 132, 255))
        rect(px, 2, 3, 6, 12, ORANGE)
        rect(px, 7, 3, 7, 12, OUTLINE)

    draw_icon("deco-sliders.png", sliders)
    draw_icon("deco-panel.png", panel)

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

    # 已废素材清理:草地七版皆废(空态底部不放地面装饰,用户定案);
    # junimo 三色/木箱/齿轮随 0.51.8 一起退役(箱子丢文件夹开合两态、
    # 齿轮把设置导航的每页图标一刀切,均还原 DSH 原生)
    for dead in ("grass-strip.png", "deco-junimo.png", "deco-junimo-gold.png",
                 "deco-junimo-purple.png", "deco-chest.png", "deco-gear.png"):
        (out / dead).unlink(missing_ok=True)
    print(f"完成 → {out}")


if __name__ == "__main__":
    main()
