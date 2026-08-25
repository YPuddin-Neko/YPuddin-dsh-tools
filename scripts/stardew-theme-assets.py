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

    # junimo 是白模(游戏内靠染色),乘法染色再放大;三只不同颜色沿草地散布
    junimo_src = content / "Characters/Junimo..png"
    if junimo_src.exists():
        frame = Image.open(junimo_src).convert("RGBA").crop((0, 0, 16, 16))
        for name, tint in (
            ("deco-junimo.png", (90, 190, 100)),
            ("deco-junimo-gold.png", (235, 195, 90)),
            ("deco-junimo-purple.png", (190, 130, 225)),
        ):
            tinted = ImageChops.multiply(frame, Image.new("RGBA", frame.size, (*tint, 255)))
            tinted.putalpha(frame.getchannel("A"))
            tinted.resize((96, 96), Image.NEAREST).save(out / name)
            print(f"{name}: 96x96")

    # 工作区行的文件夹 → 木箱。整只箱(16x32)缩到行内 12px 会糊成深色一坨,
    # 只取「去盖的箱体下半截」(16x16):木板纹+铁箍+锁扣在小尺寸下仍清晰
    chest_src = content / "TileSheets/Craftables..png"
    if chest_src.exists():
        chest = Image.open(chest_src).convert("RGBA").crop((32, 528, 48, 544))
        chest = chest.crop(chest.getbbox())
        chest = chest.resize((chest.width * 5, chest.height * 5), Image.NEAREST)
        chest.save(out / "deco-chest.png")
        print(f"deco-chest.png: {chest.width}x{chest.height}")

    # 手绘像素图标(游戏调色盘:描边 #44121C / 木深 #5B2B2A / 橙 #E08914 / 高光 #FFC96E)
    # ——齿轮(设置)、三滑杆(视图选项)、面板(收起侧边栏);游戏图集里没有
    # 透明底的现成款,页签里的都烙死在不透明底上抠不出来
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

    def gear(px):
        # 4 正向齿 + 圆盘 + 深色轮毂
        rect(px, 6, 0, 9, 2, OUTLINE); rect(px, 7, 1, 8, 2, ORANGE)
        rect(px, 6, 13, 9, 15, OUTLINE); rect(px, 7, 13, 8, 14, ORANGE)
        rect(px, 0, 6, 2, 9, OUTLINE); rect(px, 1, 7, 2, 8, ORANGE)
        rect(px, 13, 6, 15, 9, OUTLINE); rect(px, 13, 7, 14, 8, ORANGE)
        rect(px, 3, 3, 12, 12, OUTLINE)
        rect(px, 4, 4, 11, 11, ORANGE)
        rect(px, 4, 4, 11, 4, LIGHT); rect(px, 4, 5, 4, 10, LIGHT)
        rect(px, 6, 6, 9, 9, OUTLINE); rect(px, 7, 7, 8, 8, WOOD)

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

    draw_icon("deco-gear.png", gear)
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

    # 春季草丛:v1 固定步进密篱机械、v2 散布像悬空杂草、v3 丛+隙仍有
    # 逐株切割感——单株轮廓太完整,怎么摆都是"一串草团"。v4 学游戏本体:
    # 每格叠画多株、彼此过半交叠——后排上提 4px 造高低差、前排压在上面,
    # 株距 9/11px、株型与镜像按下标伪随机,连成看不出单株的草浪;
    # 底部仍是 4px 草皮地座。所有株做双向回卷,平铺无缝。
    grass_src = content / "TerrainFeatures/grass..png"
    if grass_src.exists():
        sheet = Image.open(grass_src).convert("RGBA")
        width = 176
        height = 24
        strip = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        px = strip.load()
        for x in range(width):
            px[x, 20] = (39, 90, 44, 255)
            for y in (21, 22, 23):
                px[x, y] = (46, 107, 52, 255)
            if (x * 7) % 11 < 2:
                px[x, 22] = (78, 158, 82, 255)
            if (x * 5) % 13 < 2:
                px[x, 21] = (58, 125, 63, 255)

        def plant(x, variant, flip, y):
            tuft = sheet.crop((variant * 22, 0, variant * 22 + 22, 20))
            if flip:
                tuft = tuft.transpose(Image.FLIP_LEFT_RIGHT)
            for ox in (x - width, x, x + width):
                if ox + 22 <= 0 or ox >= width:
                    continue
                if ox < 0:
                    strip.alpha_composite(tuft.crop((-ox, 0, 22, 20)), (0, y))
                elif ox + 22 > width:
                    strip.alpha_composite(tuft.crop((0, 0, width - ox, 20)), (ox, y))
                else:
                    strip.alpha_composite(tuft, (ox, y))

        # ⚠️ 无缝的硬前提:步距必须整除周期(176=22×8=16×11),株型/镜像/抖动
        # 表长必须等于株数——否则图案在每个平铺边界相位跳变,页面上每 220px
        # 一道竖向切缝(v4 初版踩过:步距 9、伪随机模 3 都除不尽)。
        BACK = [(0, False), (1, True), (2, False), (1, False), (0, True), (2, True),
                (1, False), (0, False), (2, True), (0, True), (1, False), (2, False),
                (2, True), (0, False), (1, True), (2, False), (1, True), (0, False),
                (1, False), (2, True), (0, True), (1, True)]        # 22 株,步距 8
        FRONT = [(1, False, 0), (2, True, 2), (0, False, 3), (2, False, 1),
                 (1, True, 2), (0, False, 0), (2, True, 1), (1, False, 3),
                 (0, True, 0), (1, False, 3), (2, False, 1), (0, True, 2),
                 (1, True, 3), (0, False, 1), (2, True, 0), (1, False, 2)]  # 16 株,步距 11
        for i, (variant, flip) in enumerate(BACK):
            plant(1 + i * 8, variant, flip, 0)
        for i, (variant, flip, jitter) in enumerate(FRONT):
            plant(3 + i * 11 + jitter, variant, flip, 4)
        # 接缝叠压顺序对齐:行首几株补画一遍,让"下一周期开头盖住上一周期
        # 尾巴"的关系在单张回卷图里也成立
        for i, (variant, flip) in enumerate(BACK[:3]):
            plant(1 + i * 8, variant, flip, 0)
        for i, (variant, flip, jitter) in enumerate(FRONT[:2]):
            plant(3 + i * 11 + jitter, variant, flip, 4)

        strip = strip.resize((width * 6, height * 6), Image.NEAREST)
        strip.save(out / "grass-strip.png")
        print(f"grass-strip.png: {strip.width}x{strip.height}")
    print(f"完成 → {out}")


if __name__ == "__main__":
    main()
