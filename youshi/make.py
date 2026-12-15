# 専用用紙(はがきサイズ 100×148mm)を作る。寸法はすべて mm。
#   python3 youshi/make.py  → youshi/*.svg と youshi/print.html
from pathlib import Path

W, H = 100, 148
# 白黒印刷できる。読み取るのは y=16〜132 の範囲だけで、文字はその外に置く
INK = '#000'
MARKERS = [(9, 9), (91, 9), (91, 139), (9, 139)]  # 四隅マーカーの中心
CX, CY = 50, 73      # 枠の中心

# ArUco(ARUCO_MIP_36h12)の ID 0〜3。6×6 の模様で 1 が白。順に 左上・右上・右下・左下
ARUCO = [
    '110100 101011 011000 111010 000010 011101',
    '011000 000000 000100 010011 010011 100101',
    '000100 100000 011011 111011 111001 110010',
    '111111 111000 101011 010110 110010 110100',
]

def marker(i, x, y):
    """9mm の ArUco マーカー(黒枠を含めて 8×8 マス)"""
    c = 9 / 8
    out = f'<rect x="{x-4.5}" y="{y-4.5}" width="9" height="9" fill="{INK}"/>'
    for row, bits in enumerate(ARUCO[i].split()):
        for col, bit in enumerate(bits):
            if bit == '1':
                out += (f'<rect x="{x-4.5+(col+1)*c}" y="{y-4.5+(row+1)*c}" '
                        f'width="{c}" height="{c}" fill="#fff"/>')
    return out

# アプリのテンプレートと同じ形(900px 座標)
def circle(x, y, r): return ('c', x, y, r)
def poly(*p): return ('p', p)
SHAPES = [
    ('circle', 66/640, [circle(450, 450, 320)]),
    ('square', 64/580, [poly((160,160),(740,160),(740,740),(160,740))]),
    ('triangle', 68/700, [poly((450,130),(800,730),(100,730))]),
    ('cat', 70/640, [circle(450,500,270), poly((450,500),(210,378),(200,130),(392,236)),
                           poly((450,500),(690,378),(700,130),(508,236))]),
    ('bear', 70/660, [circle(450,500,270), circle(240,280,120), circle(660,280,120)]),
]

def bbox(shapes):
    pts = []
    for s in shapes:
        if s[0] == 'c': pts += [(s[1]-s[3], s[2]-s[3]), (s[1]+s[3], s[2]+s[3])]
        else: pts += s[1]
    xs, ys = zip(*pts)
    return (min(xs)+max(xs))/2, (min(ys)+max(ys))/2

def frame(k, shapes, line=2.5):
    mx, my = bbox(shapes)
    def el(s, style):
        if s[0] == 'c': return f'<circle cx="{s[1]}" cy="{s[2]}" r="{s[3]}" {style}/>'
        return f'<polygon points="{" ".join(f"{x},{y}" for x, y in s[1])}" {style}/>'
    # 太い線の上から内側を白で塗ると、外周だけが残る
    outer = f'fill="none" stroke="{INK}" stroke-width="{2*line/k:.2f}" stroke-linejoin="round"'
    body = ''.join(el(s, outer) for s in shapes) + ''.join(el(s, 'fill="#fff"') for s in shapes)
    return f'<g transform="translate({CX} {CY}) scale({k:.5f}) translate({-mx} {-my})">{body}</g>'

def text(x, y, s, size, extra=''):
    return (f'<text x="{x}" y="{y}" font-size="{size}" fill="{INK}" text-anchor="middle" '
            f'font-family="Hiragino Maru Gothic ProN, Hiragino Sans, sans-serif" {extra}>{s}</text>')

def sheet(index):
    key, k, shapes = SHAPES[index]
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}mm" height="{H}mm" viewBox="0 0 {W} {H}">'
            f'<rect width="{W}" height="{H}" fill="#fff"/>'
            + ''.join(marker(i, *m) for i, m in enumerate(MARKERS))
            + text(50, 10.5, '太い黒ペンで かいてね', 3.6)
            + frame(k, shapes)
            + '</svg>')

out = Path(__file__).parent
pages = []
for i, (key, *_) in enumerate(SHAPES):
    svg = sheet(i)
    (out / f'{key}.svg').write_text(svg, encoding='utf-8')
    pages.append(svg)
(out / 'print.html').write_text(
    '<!DOCTYPE html>\n<html lang="ja"><meta charset="utf-8"><title>専用用紙(はがき)</title><style>'
    '@page{size:100mm 148mm;margin:0}body{margin:0;background:#888;display:flex;flex-wrap:wrap;gap:4mm}'
    'svg{display:block}@media print{body{display:block;background:none}svg{break-after:page}}'
    '</style><body>' + ''.join(pages) + '</body></html>\n', encoding='utf-8')
