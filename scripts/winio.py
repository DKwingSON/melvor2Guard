"""Lock-screen-safe window capture + background input for Melvor Idle 2 (Godot 4).

Verified on Windows 11 (Chinese locale), Melvor Idle 2 v0.11.9-alpha.7:
  * PrintWindow(hwnd, hdc, PW_RENDERFULLCONTENT) captures the Direct3D12 window
    even while the session is locked / covered by LogonUI.
  * PostMessage WM_MOUSEMOVE/WM_LBUTTONDOWN/WM_LBUTTONUP clicks are processed by
    Godot's WndProc while locked; the real cursor is not moved and focus is not
    stolen.
  * PostMessage WM_MOUSEWHEEL scrolls list panels (lParam = x,y in window coords,
    wParam high word = signed delta, -120 per notch down).

Coordinates are window-local pixels (window is 0,0 1920x1080 borderless in the
reference setup). No clicks are sent from here unless run_steps() is called.
"""
import ctypes
import ctypes.wintypes as wt
import time

from PIL import Image

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32

WM_MOUSEMOVE = 0x0200
WM_LBUTTONDOWN = 0x0201
WM_LBUTTONUP = 0x0202
WM_MOUSEWHEEL = 0x020A
MK_LBUTTON = 0x0001


def find_window(title_sub='Melvor'):
    res = []

    @ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
    def cb(h, l):
        if user32.IsWindowVisible(h):
            n = user32.GetWindowTextLengthW(h)
            if n:
                buf = ctypes.create_unicode_buffer(n + 1)
                user32.GetWindowTextW(h, buf, n + 1)
                if title_sub.lower() in buf.value.lower():
                    res.append(h)
        return True

    user32.EnumWindows(cb, 0)
    return res[0] if res else None


def window_rect(hwnd):
    r = wt.RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(r))
    return r.left, r.top, r.right - r.left, r.bottom - r.top


def printwindow(hwnd=None):
    """Capture the game window into a PIL RGB image; returns None if not found."""
    hwnd = hwnd or find_window()
    if not hwnd:
        return None
    l, t, w, h = window_rect(hwnd)
    if w <= 0 or h <= 0:
        return None
    hdc = user32.GetWindowDC(hwnd)
    mdc = gdi32.CreateCompatibleDC(hdc)
    bmp = gdi32.CreateCompatibleBitmap(hdc, w, h)
    gdi32.SelectObject(mdc, bmp)
    user32.PrintWindow(hwnd, mdc, 2)

    class BMIH(ctypes.Structure):
        _fields_ = [('biSize', wt.DWORD), ('biWidth', wt.LONG), ('biHeight', wt.LONG),
                    ('biPlanes', wt.WORD), ('biBitCount', wt.WORD), ('biCompression', wt.DWORD),
                    ('biSizeImage', wt.DWORD), ('biXPelsPerMeter', wt.LONG),
                    ('biYPelsPerMeter', wt.LONG), ('biClrUsed', wt.DWORD), ('biClrImportant', wt.DWORD)]

    bi = BMIH()
    bi.biSize = ctypes.sizeof(BMIH)
    bi.biWidth = w
    bi.biHeight = -h
    bi.biPlanes = 1
    bi.biBitCount = 32
    bi.biCompression = 0
    buf = ctypes.create_string_buffer(w * h * 4)
    gdi32.GetDIBits(mdc, bmp, 0, h, buf, ctypes.byref(bi), 0)
    img = Image.frombuffer('RGBA', (w, h), buf, 'raw', 'BGRA', 0, 1).convert('RGB')
    gdi32.DeleteObject(bmp)
    gdi32.DeleteDC(mdc)
    user32.ReleaseDC(hwnd, hdc)
    return img


def click(x, y, hwnd=None):
    """Background left click at window-local (x, y)."""
    hwnd = hwnd or find_window()
    if not hwnd:
        raise RuntimeError('Melvor2 window not found')
    lp = (int(y) << 16) | (int(x) & 0xFFFF)
    user32.PostMessageW(hwnd, WM_MOUSEMOVE, 0, lp)
    time.sleep(0.05)
    user32.PostMessageW(hwnd, WM_LBUTTONDOWN, MK_LBUTTON, lp)
    time.sleep(0.08)
    user32.PostMessageW(hwnd, WM_LBUTTONUP, 0, lp)


def longpress(x, y, hold=0.9, hwnd=None):
    """Background left-button hold at window-local (x, y) (opens item context menu)."""
    hwnd = hwnd or find_window()
    if not hwnd:
        raise RuntimeError('Melvor2 window not found')
    lp = (int(y) << 16) | (int(x) & 0xFFFF)
    user32.PostMessageW(hwnd, WM_MOUSEMOVE, 0, lp)
    time.sleep(0.08)
    user32.PostMessageW(hwnd, WM_LBUTTONDOWN, MK_LBUTTON, lp)
    time.sleep(float(hold))
    user32.PostMessageW(hwnd, WM_LBUTTONUP, 0, lp)
    time.sleep(0.25)


def type_text(text, char_gap=0.1, hwnd=None):
    """Post WM_CHAR for each character (UTF-16 units) into the focused text field."""
    hwnd = hwnd or find_window()
    if not hwnd:
        raise RuntimeError('Melvor2 window not found')
    WM_CHAR = 0x0102
    for ch in str(text):
        raw = ch.encode('utf-16-le')
        for i in range(0, len(raw), 2):
            code = int.from_bytes(raw[i:i + 2], 'little')
            user32.PostMessageW(hwnd, WM_CHAR, code, 1)
            time.sleep(float(char_gap))


def pick_blue_cell(boxes, min_pixels=12, ratio=2.0):
    """Screenshot and click the cell box whose icon has distinct blue pixels.

    Used after a bank search to pick 铜制箭矢 (blue fletching) over 铜制箭头
    (all gold) regardless of result order. boxes: [[x0,y0,x1,y1], ...].
    Returns the clicked box index.
    """
    img = printwindow().convert('RGB')
    px = img.load()
    scores = []
    for x0, y0, x1, y1 in boxes:
        n = 0
        for y in range(y0 + 6, y1 - 16):
            for x in range(x0 + 6, x1 - 6):
                r, g, b = px[x, y]
                if b >= r + 22 and b >= 95 and g >= 70:
                    n += 1
        scores.append(n)
    best = max(range(len(boxes)), key=lambda i: scores[i])
    others = [scores[i] for i in range(len(boxes)) if i != best]
    if scores[best] < min_pixels or (others and max(others) * ratio > scores[best]):
        raise RuntimeError('pick_blue_cell: 未识别到蓝羽箭矢单元格 scores=%s' % scores)
    x0, y0, x1, y1 = boxes[best]
    click((x0 + x1) // 2, (y0 + y1) // 2)
    return best


def wheel(x, y, notches, hwnd=None):
    """Background wheel scroll at (x, y). Positive notches = scroll up, negative = down."""
    hwnd = hwnd or find_window()
    if not hwnd:
        raise RuntimeError('Melvor2 window not found')
    delta = int(notches) * 120
    wp = ((delta & 0xFFFF) << 16)
    lp = ((int(y) & 0xFFFF) << 16) | (int(x) & 0xFFFF)
    user32.PostMessageW(hwnd, WM_MOUSEWHEEL, wp, lp)


def run_steps(steps, logger=print):
    """Execute a playbook step list. Each step: {op, ...}.
    ops: move/click {xy:[x,y], wait?}, wheel {xy, notches, wait?}, sleep {s}
    """
    for i, st in enumerate(steps):
        op = st.get('op')
        if op == 'sleep':
            time.sleep(float(st.get('s', 0.5)))
        elif op in ('click', 'move', 'longpress'):
            x, y = st['xy']
            if op == 'move':
                hwnd = find_window()
                user32.PostMessageW(hwnd, WM_MOUSEMOVE, 0, (int(y) << 16) | (int(x) & 0xFFFF))
            elif op == 'longpress':
                longpress(x, y, st.get('hold', 0.9))
            else:
                click(x, y)
            time.sleep(float(st.get('wait', 0.7)))
        elif op == 'type':
            type_text(st.get('text', ''), st.get('gap', 0.1))
            time.sleep(float(st.get('wait', 0.5)))
        elif op == 'pick_blue':
            idx = pick_blue_cell(st['boxes'], st.get('min_pixels', 12), st.get('ratio', 2.0))
            logger and logger(f'  pick_blue chose box {idx}')
            time.sleep(float(st.get('wait', 0.8)))
        elif op == 'wheel':
            x, y = st['xy']
            n = int(st.get('notches', 1))
            step = 1 if n > 0 else -1
            for _ in range(abs(n)):
                wheel(x, y, step)
                time.sleep(float(st.get('gap', 0.05)))
            time.sleep(float(st.get('wait', 0.15)))
        else:
            raise ValueError(f'unknown step op: {op!r}')
        if logger:
            logger(f'  step {i + 1}/{len(steps)}: {op} {st.get("xy", "")} {st.get("notches", "")}')


if __name__ == '__main__':
    import sys
    if len(sys.argv) > 1 and sys.argv[1] == 'shot':
        img = printwindow()
        out = sys.argv[2] if len(sys.argv) > 2 else 'melvor_shot.png'
        img.save(out)
        print('saved', out, img.size)
    elif len(sys.argv) > 1 and sys.argv[1] == 'find':
        h = find_window()
        print('hwnd', h, 'rect', window_rect(h) if h else None)
    else:
        print('usage: winio.py shot [out.png] | find')
