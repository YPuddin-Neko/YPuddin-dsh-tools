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
    # 轮次状态条的活动图标(对话底部"深度求索中"那条,按当前活动换图):
    # 锤子=改代码(tools 表挥动帧,16px 下最清楚的一把)、信封=查网页、
    # 任务感叹号=等你回复(NPC 头顶那个黄色 "!",5×14)
    ("deco-hammer.png", "TileSheets/tools..png", (80, 32, 16, 16), 4),
    ("deco-mail.png", "LooseSprites/Cursors..png", (190, 423, 16, 14), 4),
    ("deco-excl.png", "LooseSprites/Cursors..png", (403, 496, 5, 14), 4),
    # Auto review 延续权限菜单的鸡图标；团队用花束，轻量模式用羽毛。
    ("perm-auto.png", "Animals/Brown Chicken..png", (0, 16, 16, 16), 4),
    ("deco-team.png", "Maps/springobjects..png", (32, 304, 16, 16), 4),
    ("preset-lite.png", "Maps/springobjects..png", (192, 288, 16, 16), 4),
    # 自动化与速度统计用咖啡，用量统计用金锭。
    ("deco-coffee.png", "Maps/springobjects..png", (177, 258, 12, 13), 4),
    ("deco-tokens.png", "Maps/springobjects..png", (0, 224, 16, 16), 4),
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

    def draw_icon(name, painter, size=16):
        img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        painter(img.load())
        img.resize((size * 5, size * 5), Image.NEAREST).save(out / name)
        print(f"{name}: {size * 5}x{size * 5}")

    def rect(px, x0, y0, x1, y1, c):
        for yy in range(y0, y1 + 1):
            for xx in range(x0, x1 + 1):
                px[xx, yy] = c

    def gear(px):
        # 4 正向齿 + 圆盘 + 深色轮毂(侧栏左下角设置钮专用,单点不撞款)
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

    # 命令行和源码按会话的 14px 网格画，避免缩小时提示符丢一列。
    def terminal(px):
        rect(px, 1, 1, 12, 12, OUTLINE)
        rect(px, 0, 2, 13, 11, OUTLINE)
        rect(px, 1, 2, 12, 11, ORANGE)
        rect(px, 1, 2, 11, 2, LIGHT)
        rect(px, 2, 3, 11, 10, (35, 34, 58, 255))
        for y, x in enumerate((3, 4, 5, 4, 3), 4):
            rect(px, x, y, x + 1, y, (255, 244, 203, 255))
        rect(px, 7, 9, 10, 9, (133, 248, 158, 255))

    def code(px):
        rect(px, 1, 0, 12, 13, OUTLINE)
        rect(px, 0, 1, 13, 12, OUTLINE)
        rect(px, 1, 1, 12, 12, LIGHT)
        rect(px, 1, 2, 12, 10, (255, 244, 203, 255))
        rect(px, 1, 12, 12, 12, ORANGE)
        for y, x in enumerate((4, 3, 2, 3, 4), 4):
            rect(px, x, y, x + 1, y, (50, 50, 110, 255))
            rect(px, 12 - x, y, 13 - x, y, (50, 50, 110, 255))

    # 会话行按原生 14px 画。每个字符对应一个像素，点号留透明。
    inks = {
        "#": OUTLINE, "o": ORANGE, "y": LIGHT,
        "w": (255, 251, 218, 255), "g": (255, 226, 62, 255),
        "s": (176, 216, 232, 255), "b": (90, 136, 174, 255),
        "d": (42, 69, 113, 255), "r": (230, 78, 63, 255),
    }

    def glyph(name, rows):
        def paint(px):
            for y, row in enumerate(rows):
                for x, ink in enumerate(row):
                    if ink != ".":
                        px[x, y] = inks[ink]
        draw_icon(f"deco-{name}.png", paint, 14)

    glyph("think", [
        "......oo......",
        ".o..........o.",
        "..o..####..o..",
        "....#wggy#....",
        "...#wwwggo#...",
        "...#wwgggo#...",
        "oo.#gggggo#.oo",
        "...#ygoogo#...",
        "....#ogoo#....",
        ".o..#yggo#..o.",
        "....######....",
        "....#wssb#....",
        ".....#bd#.....",
        "......##......",
    ])
    glyph("tool", [
        "........###...",
        ".......#ws#...",
        "......#ws#..#.",
        "......#ws#.#s#",
        "......#ss##sb#",
        ".....#wssssbb#",
        "....#wsbbbbb#.",
        "...#wsbb####..",
        "..#wsbb#......",
        ".#wsbb#.......",
        "#wsbb#........",
        "#s#b#.........",
        "#sb#..........",
        ".##...........",
    ])
    glyph("edit", [
        ".........##...",
        "........#yr#..",
        ".......##rrr#.",
        "......#ws#rrr#",
        ".....#ggsb#r#.",
        "....#wggob##..",
        "...#wggoo#....",
        "..#wggoo#.....",
        ".#wggoo#......",
        ".##goo#.......",
        ".#w#o#........",
        "#wwy#.........",
        "##y#..........",
        "###...........",
    ])
    glyph("unknown", [
        "....######....",
        "..##ygggyo##..",
        ".#ygddddddyo#.",
        ".#yddwwwwddo#.",
        "#ygdwwddwwddo#",
        "#ygdddddwwddo#",
        "#ygddddwwdddo#",
        "#yodddwwddddo#",
        "#yodddwwddddo#",
        "#yodddddddddo#",
        ".#odddwwdddo#.",
        ".#yoddddddoo#.",
        "..##oooooo##..",
        "....######....",
    ])

    def workspace(px):
        # 红瓦小屋代表工作区，下一行的目录仍用宝箱。
        rect(px, 2, 7, 13, 14, OUTLINE)
        rect(px, 3, 9, 12, 13, LIGHT)
        rect(px, 4, 9, 7, 13, WOOD)
        rect(px, 5, 10, 6, 13, (172, 79, 40, 255))
        px[6, 12] = LIGHT
        rect(px, 8, 9, 11, 12, WOOD)
        rect(px, 9, 10, 10, 11, (79, 162, 217, 255))
        px[9, 10] = (183, 246, 255, 255)
        rect(px, 10, 2, 12, 5, OUTLINE)
        rect(px, 11, 3, 11, 4, ORANGE)
        rect(px, 0, 8, 15, 8, OUTLINE)
        for y in range(1, 8):
            rect(px, 8 - y, y, 7 + y, y, OUTLINE)
            if y > 1:
                rect(px, 9 - y, y, 6 + y, y, (202, 56, 36, 255))
                px[9 - y, y] = (255, 131, 61, 255)
                px[6 + y, y] = (140, 41, 35, 255)
        for x, y in ((6, 4), (7, 4), (4, 6), (5, 6), (9, 6), (10, 6)):
            px[x, y] = (238, 86, 42, 255)

    draw_icon("deco-gear.png", gear)
    draw_icon("deco-sliders.png", sliders)
    draw_icon("deco-panel.png", panel)
    draw_icon("deco-terminal.png", terminal, 14)
    draw_icon("deco-code.png", code, 14)
    draw_icon("deco-workspace.png", workspace)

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

    # 停止键红 X:游戏取消/中断通用图标 (269,471,14,14)——发送键在 agent
    # 运行时会切换成停止态(aria-label 发送消息→停止),箭头换成它
    if cursors_src.exists():
        stop = Image.open(cursors_src).convert("RGBA").crop((269, 471, 283, 485))
        stop.resize((70, 70), Image.NEAREST).save(out / "deco-stop.png")
        print("deco-stop.png: 70x70")

    # 搜索放大镜:光标行 (80,0) 的蓝镜片放大镜,按 alpha bbox 收紧
    if cursors_src.exists():
        mag = Image.open(cursors_src).convert("RGBA").crop((80, 0, 96, 16))
        mag = mag.crop(mag.getbbox())
        mag = mag.resize((mag.width * 5, mag.height * 5), Image.NEAREST)
        mag.save(out / "deco-search.png")
        print(f"deco-search.png: {mag.width}x{mag.height}")

    # 工作区文件夹 → 金色宝箱开/合两态。Craftables 的世界物件箱压到行内
    # 13px 是一团深褐(它不是按图标尺寸画的);换 Cursors 钓鱼宝箱 HUD
    # 图标 (126,412,10,11)——游戏自己在小尺寸 UI 里用的。图集里只有闭合
    # 款(旁边红色那枚是变体不是开盖),开盖在其自身上最小合成:盖子
    # (顶 5 行)上抬 3px,缝隙填 sprite 自己的最深描边色=箱口阴影
    if cursors_src.exists():
        gold = Image.open(cursors_src).convert("RGBA").crop((126, 412, 137, 427))
        gold = gold.crop(gold.getbbox())
        w, h = gold.size
        gold.resize((w * 5, h * 5), Image.NEAREST).save(out / "deco-chest.png")
        print(f"deco-chest.png: {w * 5}x{h * 5}")
        LID, LIFT = 5, 3
        px = gold.load()
        darkest = min(
            (px[x, y] for y in range(h) for x in range(w) if px[x, y][3] > 0),
            key=lambda c: c[0] + c[1] + c[2],
        )
        opened = Image.new("RGBA", (w, h + LIFT), (0, 0, 0, 0))
        opened.alpha_composite(gold.crop((0, 0, w, LID)), (0, 0))
        opened.alpha_composite(gold.crop((0, LID, w, h)), (0, LID + LIFT))
        opx = opened.load()
        for x in range(1, w - 1):
            for gy in range(LID, LID + LIFT):
                opx[x, gy] = darkest
        opened.resize((w * 5, (h + LIFT) * 5), Image.NEAREST).save(out / "deco-chest-open.png")
        print(f"deco-chest-open.png: {w * 5}x{(h + LIFT) * 5}")

    # 开关 → 游戏选项菜单的音量滑块(OptionsSlider):轨道九宫贴图
    # (403,383,6,6) 按游戏 drawTextureBox 的九宫逻辑拉成 22x6 连续凹槽
    # (直接平铺会出分段竖缝),把手 (420,441,10,6);各 2x。开=把手右、
    # 关=把手左+CSS 去饱和(游戏禁用滑块就是灰的)
    if cursors_src.exists():
        sheet = Image.open(cursors_src).convert("RGBA")

        def nine_slice(src, w, h, c=2):
            o = Image.new("RGBA", (w, h))
            sw, sh = src.size
            o.paste(src.crop((0, 0, c, c)), (0, 0))
            o.paste(src.crop((sw - c, 0, sw, c)), (w - c, 0))
            o.paste(src.crop((0, sh - c, c, sh)), (0, h - c))
            o.paste(src.crop((sw - c, sh - c, sw, sh)), (w - c, h - c))
            o.paste(src.crop((c, 0, sw - c, c)).resize((w - 2 * c, c), Image.NEAREST), (c, 0))
            o.paste(src.crop((c, sh - c, sw - c, sh)).resize((w - 2 * c, c), Image.NEAREST), (c, h - c))
            o.paste(src.crop((0, c, c, sh - c)).resize((c, h - 2 * c), Image.NEAREST), (0, c))
            o.paste(src.crop((sw - c, c, sw, sh - c)).resize((c, h - 2 * c), Image.NEAREST), (w - c, c))
            o.paste(src.crop((c, c, sw - c, sh - c)).resize((w - 2 * c, h - 2 * c), Image.NEAREST), (c, c))
            return o

        track = nine_slice(sheet.crop((403, 383, 409, 389)), 22, 6)
        track.resize((44, 12), Image.NEAREST).save(out / "deco-toggle-track.png")
        knob = sheet.crop((420, 441, 430, 447))
        knob.resize((20, 12), Image.NEAREST).save(out / "deco-toggle-knob.png")
        print("deco-toggle-track.png: 44x12, deco-toggle-knob.png: 20x12")

    # 预设图标 → 绿 junimo(游戏里的小帮手精灵,语义就是 agent):
    # 白模乘法染色,盖住 hero 药丸/composer 药丸/菜单里的同一枚图标
    junimo_src = content / "Characters/Junimo..png"
    if junimo_src.exists():
        frame = Image.open(junimo_src).convert("RGBA").crop((0, 0, 16, 16))
        tinted = ImageChops.multiply(frame, Image.new("RGBA", frame.size, (90, 190, 100, 255)))
        tinted.putalpha(frame.getchannel("A"))
        tinted.resize((80, 80), Image.NEAREST).save(out / "deco-junimo.png")
        print("deco-junimo.png: 80x80")

    # 设置导航图标池:游戏物品按顺序循环铺满左列(用户点单的玩法)。
    # 8 个色相/形状彼此拉开:星之果实/南瓜/钻石/防风草/红宝石/上古水果/
    # 五彩碎片/祖母绿(8 号位原是礼盒,16px 下红白条纹读不出"礼物"被否,
    # 换绿宝石补齐色环);springobjects 索引 i → (16*(i%24), 16*(i//24))
    so_src = content / "Maps/springobjects..png"
    if so_src.exists():
        so = Image.open(so_src).convert("RGBA")
        so_cols = so.width // 16
        for slot, idx in ((1, 434), (2, 276), (3, 72), (4, 24), (5, 64), (6, 454), (7, 74), (8, 60)):
            x, y = 16 * (idx % so_cols), 16 * (idx // so_cols)
            spr = so.crop((x, y, x + 16, y + 16)).resize((80, 80), Image.NEAREST)
            spr.save(out / f"deco-nav-{slot}.png")
        print("deco-nav-1..8.png: 80x80")

    # ---- 思考强度滑块(0.64.0):凹槽 + 品质星把手 + 夜空填充 ----
    if cursors_src.exists():
        sheet = Image.open(cursors_src).convert("RGBA")
        # 凹槽 6x6(1px 酱红边 + 4px 米色芯)→ 8x 后 48x48,border-image 切 8 / 4px
        # 凹槽:中心 4x4 抹平成同一色再放大。原图那 4x4 的最右一列本来就更暗
        # (165,140,114 对 189,172,143),九宫 border-image 会把它拉伸成右侧一大片
        # 深色——槽子看着像"高档位那半截没点亮"。边框一圈原样保留。
        groove = sheet.crop((403, 383, 409, 389)).convert("RGBA")
        gpx = groove.load()
        inner = gpx[1, 2]
        for gy in range(1, 5):
            for gx in range(1, 5):
                gpx[gx, gy] = inner
        groove.resize((48, 48), Image.NEAREST).save(out / "slider-groove.png")
        # 品质星:银/金/紫铱 8x8 → 8x 后 64x64;把手按档位换星,关闭档用银星压暗
        for name, box in (("star-silver.png", (338, 400, 346, 408)),
                          ("star-gold.png", (346, 400, 354, 408)),
                          ("star-iridium.png", (346, 392, 354, 400))):
            sheet.crop(box).resize((64, 64), Image.NEAREST).save(out / name)
        # 档位等级链要 6 级(minimal/low/medium/high/xhigh/max),游戏只有三色星:
        # 拿金星(3 色:描边/主体/阴影)重着色补齐——铜(铜锭配色)、放射性(1.5 版
        # 放射性锭的亮绿)、棱彩(棱彩碎片式 6 帧轮转色相)。铜→银→金→铱→放射→棱彩
        # 正是游戏自己的材料等级顺序
        gold = sheet.crop((346, 400, 354, 408))
        GOLD = {(114, 36, 12, 255): "edge", (255, 255, 24, 255): "main", (239, 201, 11, 255): "shade"}

        def recolor(pal):
            o = Image.new("RGBA", gold.size)
            for y in range(8):
                for x in range(8):
                    px = gold.getpixel((x, y))
                    role = GOLD.get(px)
                    o.putpixel((x, y), (*pal[role], 255) if role else px)
            return o

        recolor({"edge": (114, 36, 12), "main": (216, 115, 4), "shade": (170, 78, 0)}) \
            .resize((64, 64), Image.NEAREST).save(out / "star-copper.png")
        recolor({"edge": (114, 36, 12), "main": (128, 232, 72), "shade": (62, 158, 44)}) \
            .resize((64, 64), Image.NEAREST).save(out / "star-radioactive.png")
        # 宝石色阶:模型报的档位多于 DSH 七键时(梯子模式)一档一色,六级金属链不够用。
        # 色值取自 springobjects 里各宝石本体的主色/暗部(祖母绿/海蓝宝/冰晶泪/紫水晶/
        # 红宝石),配上金属链就是 11 级各不相同的星,16px 下按色相就能分辨。
        # ⚠️描边一律沿用金星自己那圈褐色 (114,36,12)。品质星第 3 行是满宽横臂,
        # 描边若用宝石本体的近黑色,32px 下在浅色凹槽上就是一道黑杠(实测很扎眼);
        # 银/金/铱三颗游戏原星本来也不是纯黑描边。只换主体与暗部即可。
        STAR_EDGE = (114, 36, 12)
        for gem, pal in (
            ("emerald", {"edge": STAR_EDGE, "main": (15, 179, 58), "shade": (0, 105, 50)}),
            ("aquamarine", {"edge": STAR_EDGE, "main": (43, 197, 226), "shade": (29, 121, 147)}),
            # 蓝宝石是自配的:游戏里没有纯蓝宝石(冰晶泪太浅、和海蓝宝撞色),
            # 按同一套三色结构照游戏饱和度调了一档纯蓝填梯子的空位。
            ("sapphire", {"edge": STAR_EDGE, "main": (70, 134, 255), "shade": (34, 80, 196)}),
            ("amethyst", {"edge": STAR_EDGE, "main": (146, 74, 255), "shade": (92, 40, 190)}),
            ("ruby", {"edge": STAR_EDGE, "main": (247, 74, 74), "shade": (176, 16, 16)}),
        ):
            recolor(pal).resize((64, 64), Image.NEAREST).save(out / f"star-{gem}.png")
        prism = Image.new("RGBA", (48, 8))
        for i, (main, shade) in enumerate((((255, 72, 72), (196, 32, 40)), ((255, 160, 48), (206, 104, 16)),
                                           ((255, 232, 104), (222, 178, 32)), ((104, 226, 104), (44, 160, 60)),
                                           ((80, 164, 255), (28, 104, 208)), ((204, 104, 255), (140, 40, 214)))):
            prism.paste(recolor({"edge": STAR_EDGE, "main": main, "shade": shade}), (8 * i, 0))
        prism.resize((192, 32), Image.NEAREST).save(out / "star-prismatic-strip.png")
        print("slider-groove.png, star-silver/gold/iridium/copper/radioactive + 宝石五色, star-prismatic-strip.png")

    # composer 左下两钮(0.1.3 起原生共用 css.add,只有 aria-label 区分):
    # 指令=遗失的书(102,指令手册)、添加附件=食谱卷轴(447,白纸+文字行+木轴,
    # 16px 下就读作"一份文件",和蓝书正好配成手册/附件一对)。
    # 信封(Cursors 190,423)、小包 485、布 428、羽毛笔 446 都试过:前者过细,
    # 后几个在奶油底上发白或读不出来;箱子已被工作区文件夹占用不能复用。
    so_icons = content / "Maps/springobjects..png"
    if so_icons.exists():
        so2 = Image.open(so_icons).convert("RGBA")
        c2 = so2.width // 16
        x, y = 16 * (102 % c2), 16 * (102 // c2)
        so2.crop((x, y, x + 16, y + 16)).resize((64, 64), Image.NEAREST).save(out / "deco-command.png")
        print("deco-command.png(遗失的书)")
        # 卷轴主体是白纸,原图只有很浅的边,压到 16px 放奶油底上会发飘——按 alpha
        # 膨胀一圈木色描边(游戏所有图标都有深描边,补上才统一),奶油/深色底都立得住
        x, y = 16 * (447 % c2), 16 * (447 // c2)
        pad = Image.new("RGBA", (18, 18))
        pad.paste(so2.crop((x, y, x + 16, y + 16)), (1, 1))
        alpha = pad.getchannel("A")
        ring = Image.new("RGBA", pad.size, (122, 74, 43, 255))
        grown = Image.new("L", pad.size)
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            grown.paste(ImageChops.lighter(grown, ImageChops.offset(alpha, dx, dy)), (0, 0))
        ring.putalpha(ImageChops.subtract(grown, alpha))
        # 这张有色像素填满整格,描边只能往外扩(18×18),所以成品是 72px 而非 64px:
        # 密集图形对不均匀降采样不敏感,实机看没问题,别照着别处的"必须 16 整数倍"硬改。
        Image.alpha_composite(ring, pad).resize((72, 72), Image.NEAREST).save(out / "deco-attach.png")
        print("deco-attach.png(食谱卷轴+木色描边)")

    # 权限预设三图标(composer 权限菜单 + 触发钮,CSS 里按 16px 渲染):三种颜色的鸡,
    # 颜色本身承担权限递进——蓝=只看不动、金=可动手改、虚空(深灰+红眼)=完全权限。
    # 取侧面行走帧(0,16):正面帧压到 16px 只是一团,侧面能读出冠/喙/尾。
    # **不套木色描边**:鸡的原图自带深棕描边,再补一圈在 16px 下糊成一团黑(试过,弃)。
    # 成品必须是 16 的整数倍(64px):CSS 框 16px,曾做成 72px(18×4),72/16=4.5,
    # 浏览器最近邻降采样不均匀丢列,1px 细手柄整格被抹掉(那版斜置锤读成了钉子)。
    # 历史:最早用游戏菜单页签的地图/锤子,页签贴图自带外框、并排看很突兀(用户原话
    # "有个边框很不和谐");中间试过 tools 表的放大镜+斜置锤,最后定为鸡。
    #
    # ⚠️这份解包素材是 1.4 之前的,**没有金鸡**(Animals 只有白/棕/蓝/虚空)。金鸡由
    # 白鸡按调色板重上色而来:白鸡身体是三档奶油色,一对一映射到金锭(336)与金矿石
    # (384)的金色三档,喙/脚从黄改橙(否则与金色身体同色糊住),鸡冠红保留作对比。
    GOLD_MAP = {
        (255, 225, 174, 255): (255, 244, 127, 255),  # 身体高光 → 淡金(金锭)
        (221, 160, 89, 255): (255, 205, 25, 255),    # 身体中间 → 金(金锭略压)
        (226, 148, 59, 255): (255, 190, 59, 255),    # 身体次中间 → 金矿石亮金
        (153, 79, 22, 255): (198, 116, 62, 255),     # 身体暗部 → 金锭棕金
        (255, 217, 33, 255): (255, 140, 20, 255),    # 喙/脚 → 橙
    }
    animals = content / "Animals"
    for name, fowl, recolor in (("perm-view.png", "Blue Chicken..png", None),
                                ("perm-write.png", "White Chicken..png", GOLD_MAP),
                                ("perm-full.png", "Void Chicken..png", None)):
        src = animals / fowl
        if not src.exists():
            continue
        tile = Image.open(src).convert("RGBA").crop((0, 16, 16, 32))
        if recolor is not None:
            painted = Image.new("RGBA", tile.size)
            px = tile.load()
            for x in range(tile.width):
                for y in range(tile.height):
                    painted.putpixel((x, y), recolor.get(px[x, y], px[x, y]))
            tile = painted
        tile.resize((64, 64), Image.NEAREST).save(out / name)
    print("perm-view(蓝鸡)/perm-write(金鸡=白鸡重上色)/perm-full(虚空鸡).png 64x64")
    # 小闪光 2 帧(8x8:四芒大/小)→ 4x 后 64x32;拉满时绕着紫铱星眨
    sp = Image.new("RGBA", (16, 8))
    for cx, cy, arm in ((3, 3, 3), (11, 3, 1)):
        col = (255, 255, 255, 235)
        for d in range(-arm, arm + 1):
            sp.putpixel((cx + d, cy), col)
            sp.putpixel((cx, cy + d), col)
    sp.resize((64, 32), Image.NEAREST).save(out / "sparkle-strip.png")
    print("sparkle-strip.png 64x32")
    # 0.63.0 的火苗/把手/祝尼魔条随重做退役
    for dead in ("flame-strip.png", "slider-handle.png", "junimo-strip.png", "star-spin-strip.png", "sky-strip.png"):
        (out / dead).unlink(missing_ok=True)

    # 已废素材清理:草地七版皆废(空态底部不放地面装饰,用户定案);
    # 金/紫 junimo 随 0.51.8 退役(绿的在 0.51.13 当预设图标复活,
    # 齿轮在 0.51.14 回归侧栏设置钮);复选框开关被滑块开关取代
    for dead in ("grass-strip.png", "deco-junimo-gold.png", "deco-junimo-purple.png",
                 "deco-check-off.png", "deco-check-on.png"):
        (out / dead).unlink(missing_ok=True)
    print(f"完成 → {out}")


if __name__ == "__main__":
    main()
