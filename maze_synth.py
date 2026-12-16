"""색상 영역을 기준으로 격자 미로를 생성하고 정답 경로를 찾는다."""
from collections import deque

import numpy as np
from PIL import Image


def largest_component(mask):
    """가장 큰 연결 영역 하나만 남긴다 (물체가 여러 조각이면 미로가 끊기므로)."""
    h, w = mask.shape
    seen = np.zeros_like(mask, dtype=bool)
    best = []
    for sy, sx in zip(*np.nonzero(mask)):
        if seen[sy, sx]:
            continue
        comp, q = [], deque([(sy, sx)])
        seen[sy, sx] = True
        while q:
            y, x = q.popleft()
            comp.append((y, x))
            for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                ny, nx = y + dy, x + dx
                if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not seen[ny, nx]:
                    seen[ny, nx] = True
                    q.append((ny, nx))
        if len(comp) > len(best):
            best = comp
    out = np.zeros_like(mask, dtype=bool)
    if best:
        ys, xs = zip(*best)
        out[list(ys), list(xs)] = True
    return out


def square_crop(img, mask, size, pad=0.08):
    """물체를 중앙에 두고 정사각형으로 자른 뒤 size x size 로 맞춘다."""
    ys, xs = np.nonzero(mask)
    y0, y1, x0, x1 = ys.min(), ys.max(), xs.min(), xs.max()
    side = int(max(y1 - y0, x1 - x0) * (1 + 2 * pad)) + 1
    cy, cx = (y0 + y1) // 2, (x0 + x1) // 2
    box = (cx - side // 2, cy - side // 2, cx - side // 2 + side, cy - side // 2 + side)
    img_c = img.crop(box).resize((size, size), Image.BICUBIC)            # 밖은 검정으로 채워짐
    m_c = Image.fromarray(mask.astype(np.uint8) * 255).crop(box).resize((size, size), Image.NEAREST)
    return img_c, np.array(m_c) > 127


# ---------------------------------------------------------------- 색 군집
def kmeans_colors(pixels, k, iters=10, seed=0):
    rng = np.random.default_rng(seed)
    k = min(k, len(pixels))
    centers = pixels[rng.choice(len(pixels), k, replace=False)].astype(float)
    for _ in range(iters):
        d = ((pixels[:, None, :] - centers[None]) ** 2).sum(-1)
        lab = d.argmin(1)
        for i in range(k):
            if (lab == i).any():
                centers[i] = pixels[lab == i].mean(0)
    return lab


# ---------------------------------------------------------------- 미로
class MaskMaze:
    def __init__(self, cell_mask, region, rng):
        self.inside = cell_mask            # (N, N) bool: 이 칸이 물체 안인가
        self.region = region               # (N, N) int : 색 영역 번호
        self.N = cell_mask.shape[0]
        self.rng = rng
        self.open = set()                  # 뚫린 벽: frozenset({cellA, cellB})
        self.cells = [(x, y) for y in range(self.N) for x in range(self.N) if cell_mask[y, x]]

    def nbrs(self, x, y):
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            nx, ny = x + dx, y + dy
            if 0 <= nx < self.N and 0 <= ny < self.N and self.inside[ny, nx]:
                yield nx, ny

    def _grow_tree(self, start, comp, cid):
        """Alternate probabilistically between the newest and a random active cell."""
        active = [start]
        region = self.region[start[1], start[0]]
        use_newest = self.rng.random() < 0.5
        while active:
            index = len(active) - 1 if use_newest else self.rng.randrange(len(active))
            cell = active[index]
            neighbors = [n for n in self.nbrs(*cell)
                         if n not in comp and self.region[n[1], n[0]] == region]
            if not neighbors:
                active.pop(index)
                continue
            neighbor = self.rng.choice(neighbors)
            comp[neighbor] = cid
            self.open.add(frozenset((cell, neighbor)))
            active.append(neighbor)
            use_newest = self.rng.random() < 0.5

    def build(self, route=()):
        """같은 색상 영역의 통로를 만들고 영역 사이를 연결한다."""
        # 정답길이 지정된 경우 하나의 연결 요소로 유지한다.
        comp = dict.fromkeys(route, 0)
        cid = int(bool(route))
        self.open.update(frozenset((a, b)) for a, b in zip(route, route[1:]))
        for s in self.cells:
            if s in comp:
                continue
            comp[s] = cid
            self._grow_tree(s, comp, cid)
            cid += 1
        # 2) 영역끼리 무작위로 한 곳씩만 이어 붙이기 (Kruskal) -> 전체가 하나의 완전 미로
        parent = list(range(cid))

        def find(i):
            while parent[i] != i:
                parent[i] = parent[parent[i]]
                i = parent[i]
            return i
        edges = [(a, b) for a in self.cells for b in self.nbrs(*a) if a < b and comp[a] != comp[b]]
        self.rng.shuffle(edges)
        for a, b in edges:
            ra, rb = find(comp[a]), find(comp[b])
            if ra != rb:
                parent[ra] = rb
                self.open.add(frozenset((a, b)))
        if route:
            self.entrance, self.exit = route[0], route[-1]
        else:
            mid = self.N / 2
            self.entrance = min(self.cells, key=lambda c: (c[0], abs(c[1] - mid)))
            self.exit = max(self.cells, key=lambda c: (c[0], -abs(c[1] - mid)))
        return self

    def solve(self):
        """BFS로 입구 -> 출구 경로를 찾는다. 없으면 None (= 풀 수 없는 미로)."""
        prev = {self.entrance: None}
        q = deque([self.entrance])
        while q:
            c = q.popleft()
            if c == self.exit:
                path = []
                while c is not None:
                    path.append(c)
                    c = prev[c]
                return path[::-1]
            for n in self.nbrs(*c):
                if n not in prev and frozenset((c, n)) in self.open:
                    prev[n] = c
                    q.append(n)
        return None
