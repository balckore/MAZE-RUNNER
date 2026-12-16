"""사진으로 미로를 생성하고 웹 화면을 제공하는 FastAPI 서버."""

import base64
import io
import random
import time
import uuid
from collections import OrderedDict, deque
from pathlib import Path

import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps

from maze_synth import MaskMaze, kmeans_colors, largest_component, square_crop
from segment import segment

BASE = Path(__file__).resolve().parent

# 난이도 규칙: 격자 칸 수 / 색 영역 수 / 입구·출구 배치
LEVELS = {
    "easy":   dict(label="쉬움",   N=16, cell=32, k=3, gates="side"),
    "normal": dict(label="보통",   N=24, cell=21, k=4, gates="varied"),
    "hard":   dict(label="어려움", N=32, cell=16, k=5, gates="far"),
}
SIDES = {"T": (0, -1), "R": (1, 0), "B": (0, 1), "L": (-1, 0)}
BIT = {"T": 1, "R": 2, "B": 4, "L": 8}

IMAGES = OrderedDict()     # image_id -> dict(img, mask, point)

app = FastAPI(title="MazeRunner")


def _remember(store, key, value, limit=40):
    store[key] = value
    store.move_to_end(key)
    while len(store) > limit:
        store.popitem(last=False)


def _png_url(img):
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


# ------------------------------------------------------------------ 미로 만들기
def _wall_color(rgb):
    """사진의 벽 색을 유지하되 흰 통로와 구분되도록 밝은 색만 낮춘다."""
    color = np.asarray(rgb, dtype=float)
    luma = color @ np.array([0.299, 0.587, 0.114])
    if luma > 195:
        color = color * (195 / luma)
    return "#%02x%02x%02x" % tuple(np.rint(color).astype(int))


def _outside_sides(maze, c):
    """미로 바깥으로 '뻥 뚫린' 방향 (그 방향 끝까지 물체 칸이 없음) -> 입구/출구 표시가 벽과 겹치지 않음"""
    x, y = c
    out = []
    for s, (dx, dy) in SIDES.items():
        nx, ny = x + dx, y + dy
        while 0 <= nx < maze.N and 0 <= ny < maze.N and not maze.inside[ny, nx]:
            nx, ny = nx + dx, ny + dy
        if not (0 <= nx < maze.N and 0 <= ny < maze.N):
            out.append(s)
    return out


def _bfs(maze, start):
    dist = {start: 0}
    q = deque([start])
    while q:
        c = q.popleft()
        for n in maze.nbrs(*c):
            if n not in dist and frozenset((c, n)) in maze.open:
                dist[n] = dist[c] + 1
                q.append(n)
    return dist


def _pick_gates(maze, mode, gate_seed=None):
    """난이도에 따라 좌우 고정, 외곽 무작위, 최대 경로 방식으로 입구·출구를 고른다."""
    if mode != "side":
        border = [c for c in maze.cells if _outside_sides(maze, c)]
    if mode == "varied":
        gate_rng = random.Random(gate_seed)
        start = gate_rng.choice(border)
        distances = [abs(x - start[0]) + abs(y - start[1]) for x, y in border]
        min_distance = max(1, (3 * max(distances) + 4) // 5)
        exits = [cell for cell, distance in zip(border, distances) if distance >= min_distance]
        maze.entrance, maze.exit = start, gate_rng.choice(exits)
    elif mode == "far":
        d0 = _bfs(maze, border[0])
        a = max(border, key=lambda c: d0.get(c, -1))
        da = _bfs(maze, a)
        b = max(border, key=lambda c: da.get(c, -1))
        maze.entrance, maze.exit = a, b
    cx = cy = maze.N / 2

    def side_for(c, prefer):
        opts = _outside_sides(maze, c)
        if prefer in opts:
            return prefer
        # 미로 중심에서 먼 쪽으로 열기
        return max(opts, key=lambda s: SIDES[s][0] * (c[0] - cx) + SIDES[s][1] * (c[1] - cy))
    return side_for(maze.entrance, "L"), side_for(maze.exit, "R")


# Desired extra moves over the shortest route through the silhouette.
DETOUR_TARGETS = {"normal": (0.30, 4, 14), "hard": (0.45, 8, 20)}


def _extend_short_route(maze, path, target, rng):
    start, goal = path[0], path[-1]
    distance = {start: 0}
    queue = deque([start])
    while goal not in distance:
        cell = queue.popleft()
        for neighbor in maze.nbrs(*cell):
            if neighbor not in distance:
                distance[neighbor] = distance[cell] + 1
                queue.append(neighbor)

    direct_moves = distance[goal]
    ratio, minimum, maximum = target
    desired_moves = direct_moves + min(maximum, max(minimum, round(direct_moves * ratio)))
    missing = desired_moves - (len(path) - 1)
    if missing <= 0:
        return path

    route = list(path)
    occupied = set(route)
    available = set(maze.cells)
    # A square detour replaces one edge with three, adding two moves.
    for _ in range((missing + 1) // 2):
        options = []
        for i, ((x, y), (nx, ny)) in enumerate(zip(route, route[1:])):
            dx, dy = ny - y, x - nx
            for sign in (-1, 1):
                a = (x + sign * dx, y + sign * dy)
                b = (nx + sign * dx, ny + sign * dy)
                if a in available and b in available and a not in occupied and b not in occupied:
                    options.append((i, a, b))
        if not options:
            break
        i, a, b = rng.choice(options)
        route[i + 1:i + 1] = [a, b]
        occupied.update((a, b))
    return route


def _wall_grid(maze, gates):
    """칸마다 벽 비트 (위1 오른2 아래4 왼8), 물체 밖 = -1"""
    N = maze.N
    g = np.full((N, N), -1, int)
    for c in maze.cells:
        x, y = c
        v = 0
        for s, (dx, dy) in SIDES.items():
            if (c, s) in gates:
                continue
            n = (x + dx, y + dy)
            if n in maze._cellset and frozenset((c, n)) in maze.open:
                continue
            v |= BIT[s]
        g[y, x] = v
    return g


def _segments(maze, grid, colors):
    """그릴 벽 선분 목록 [x1, y1, x2, y2, 색] (칸 단위 좌표). 안쪽 벽은 한 번만."""
    segs = []
    for (x, y) in maze.cells:
        v = grid[y, x]
        col = colors[y][x]
        for s, seg in (("T", (x, y, x + 1, y)), ("R", (x + 1, y, x + 1, y + 1)),
                       ("B", (x, y + 1, x + 1, y + 1)), ("L", (x, y, x, y + 1))):
            if not v & BIT[s]:
                continue
            dx, dy = SIDES[s]
            n = (x + dx, y + dy)
            if s in ("T", "L") and n in maze._cellset:
                continue           # 이웃 칸이 오른쪽/아래 벽으로 이미 그림
            segs.append([*seg, col])
    return segs


# Minimum playable cells for one more loop, ordered by difficulty.
BRAID_THRESHOLDS = {"normal": (120, 260), "hard": (120, 220, 360, 520)}


def _braid_branches(maze, path, level, rng):
    limit = sum(len(maze.cells) >= threshold for threshold in BRAID_THRESHOLDS.get(level, ()))
    if not limit:
        return

    # Label each tree branch by the first cell after it leaves the solution.
    # Linking two cells within one branch cannot create an entrance-exit shortcut.
    solution = set(path)
    branch = {}
    degree = {}
    for anchor in path:
        for root in maze.nbrs(*anchor):
            if root in solution or frozenset((anchor, root)) not in maze.open:
                continue
            branch[root] = root
            stack = [(root, anchor)]
            while stack:
                cell, parent = stack.pop()
                neighbors = [n for n in maze.nbrs(*cell) if frozenset((cell, n)) in maze.open]
                degree[cell] = len(neighbors)
                for neighbor in neighbors:
                    if neighbor != parent:
                        branch[neighbor] = root
                        stack.append((neighbor, cell))

    candidates = []
    for cell, root in branch.items():
        for neighbor in maze.nbrs(*cell):
            if cell >= neighbor or branch.get(neighbor) != root:
                continue
            edge = frozenset((cell, neighbor))
            if edge in maze.open:
                continue
            touches_dead_end = degree[cell] == 1 or degree[neighbor] == 1
            candidates.append((touches_dead_end, root, edge))

    rng.shuffle(candidates)
    candidates.sort(key=lambda c: c[0], reverse=True)
    used_branches = set()
    for _, root, edge in candidates:
        if root not in used_branches:
            maze.open.add(edge)
            used_branches.add(root)
            if len(used_branches) == limit:
                break


def _generate_layout(inside, region, rng, level, gate_mode):
    gate_seed = rng.randrange(1 << 30) if gate_mode == "varied" else None
    maze_seed = rng.randrange(1 << 30)
    maze = MaskMaze(inside, region, random.Random(maze_seed)).build()
    entrance_side, exit_side = _pick_gates(maze, gate_mode, gate_seed)
    path = maze.solve()
    if path is None:
        raise HTTPException(500, "풀 수 없는 미로가 만들어졌어요. 다시 시도해 주세요.")

    detour_target = DETOUR_TARGETS.get(level)
    if detour_target:
        extended = _extend_short_route(maze, path, detour_target, random.Random(maze_seed))
        if len(extended) > len(path):
            maze = MaskMaze(inside, region, random.Random(maze_seed)).build(route=extended)
            path = extended

    _braid_branches(maze, path, level, random.Random(rng.randrange(1 << 30)))
    return maze, entrance_side, exit_side, path


def build_maze(img, mask, level, seed):
    L = LEVELS[level]
    N, cell = L["N"], L["cell"]
    S = N * cell
    rng = random.Random(seed)
    photo, m = square_crop(img, largest_component(mask), S)
    cov = m.reshape(N, cell, N, cell).mean((1, 3))
    inside = largest_component(cov >= 0.5)
    if inside.sum() < 25:
        raise HTTPException(422, "물체가 너무 작거나 찾지 못했어요. 물체를 눌러 위치를 지정해 보세요.")

    pix = np.asarray(photo, dtype=float).reshape(N, cell, N, cell, 3)
    w = m.reshape(N, cell, N, cell, 1).astype(float)
    P = (pix * w).sum((1, 3)) / np.maximum(w.sum((1, 3)), 1)
    ys, xs = np.nonzero(inside)
    lab = kmeans_colors(P[ys, xs], L["k"], seed=rng.randrange(1 << 30))
    region = np.full((N, N), -1)
    region[ys, xs] = lab

    maze, g_in, g_out, path = _generate_layout(inside, region, rng, level, L["gates"])
    maze._cellset = set(maze.cells)
    gates = {(maze.entrance, g_in), (maze.exit, g_out)}

    colors = [[_wall_color(P[y, x]) if inside[y, x] else None for x in range(N)] for y in range(N)]
    grid = _wall_grid(maze, gates)
    segs = _segments(maze, grid, colors)

    cut = Image.composite(photo, Image.new("RGB", (S, S), "white"),
                          Image.fromarray((m * 255).astype(np.uint8)))
    return dict(N=N, cell=cell, S=S, level=level, cut=cut, inside=inside,
                grid=grid, segments=segs, path=path,
                entrance=dict(x=maze.entrance[0], y=maze.entrance[1], side=g_in),
                exit=dict(x=maze.exit[0], y=maze.exit[1], side=g_out))


# ------------------------------------------------------------------ API
@app.get("/api/health")
def health():
    gpu = False
    try:
        import torch
        gpu = torch.cuda.is_available()
    except Exception:
        pass
    return dict(gpu=gpu)


@app.post("/api/maze")
def api_maze(file: UploadFile = File(None), image_id: str = Form(None),
             point_x: float = Form(None), point_y: float = Form(None),
             level: str = Form("normal"), seed: int = Form(None)):
    if level not in LEVELS:
        raise HTTPException(400, "난이도 값이 잘못됐어요.")
    point = (point_x, point_y) if point_x is not None and point_y is not None else None
    t0 = time.time()

    if file is not None:
        try:
            img = ImageOps.exif_transpose(Image.open(io.BytesIO(file.file.read())))
        except Exception:
            raise HTTPException(400, "이미지를 읽을 수 없어요. JPG / PNG / WEBP 파일을 올려 주세요.")
        img.thumbnail((1024, 1024))
        image_id = uuid.uuid4().hex[:12]
        rec = dict(img=img, mask=None, point=None)
        _remember(IMAGES, image_id, rec)
    elif image_id in IMAGES:
        rec = IMAGES[image_id]
    else:
        raise HTTPException(400, "이미지를 먼저 올려 주세요.")

    if rec["mask"] is None or rec["point"] != point:          # 클릭 위치가 바뀌면 다시 분리
        rec["mask"], _ = segment(rec["img"], point)
        rec["point"] = point

    seed = seed if seed is not None else random.randrange(1 << 30)
    mz = build_maze(rec["img"].convert("RGB"), rec["mask"], level, seed)
    return dict(
        image_id=image_id, maze_id=uuid.uuid4().hex[:12], seed=seed,
        level=level, level_label=LEVELS[level]["label"],
        N=mz["N"], cell=mz["cell"], S=mz["S"],
        cells=int(mz["inside"].sum()), walls=mz["grid"].tolist(), segments=mz["segments"],
        entrance=mz["entrance"], exit=mz["exit"], path=[list(c) for c in mz["path"]],
        cutout=_png_url(mz["cut"]),
        seconds=round(time.time() - t0, 2))


# ------------------------------------------------------------------ 화면
@app.get("/")
def index():
    return FileResponse(BASE / "web" / "index.html")


app.mount("/web", StaticFiles(directory=BASE / "web"), name="web")


