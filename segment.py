"""
메이즈러너 - 물체 분리 (사진 -> 물체 마스크)

직접 지정한 점이 있으면 SAM2와 GrabCut으로 해당 물체를 우선한다.
자동 모드에서는 YOLO11로 사람 한 명을 먼저 찾고, 사람이 없으면
투명 배경, SAM2, GrabCut, 테두리 색 순서로 일반 물체를 찾는다.
"""
import os
import threading

import numpy as np
from PIL import Image
from scipy import ndimage

SAM2_WEIGHTS = os.environ.get("SAM2_WEIGHTS", "sam2.1_b.pt")
PERSON_WEIGHTS = "yolo11n-seg.pt"
_SAM = None
_SAM_FAILED = False
_LOCK = threading.Lock()
_PERSON_MODEL = None
_PERSON_LOAD_FAILED = False
_PERSON_LOCK = threading.Lock()


def _largest(mask):
    lab, n = ndimage.label(mask)
    if n == 0:
        return mask
    sizes = ndimage.sum(mask, lab, range(1, n + 1))
    return lab == (int(np.argmax(sizes)) + 1)


def _clean(mask):
    mask = ndimage.binary_opening(mask, iterations=2)
    mask = _largest(mask)
    return ndimage.binary_fill_holes(mask)


def _person_mask(img):
    """가장 넓게 보이는 사람의 마스크 하나를 반환한다."""
    global _PERSON_MODEL, _PERSON_LOAD_FAILED
    with _PERSON_LOCK:
        if _PERSON_LOAD_FAILED:
            return None
        if _PERSON_MODEL is None:
            try:
                from ultralytics import YOLO, settings
                settings.update({"runs_dir": "/tmp/ultralytics_runs"})
                _PERSON_MODEL = YOLO(PERSON_WEIGHTS)
            except Exception as exc:
                print(f"[segment] 사람 자동 분리 사용 불가: {type(exc).__name__}: {exc}")
                _PERSON_LOAD_FAILED = True
                return None
        try:
            result = _PERSON_MODEL.predict(
                img, classes=[0], conf=0.40, retina_masks=True, verbose=False, save=False
            )[0]
            if result.masks is None:
                return None
            masks = result.masks.data.cpu().numpy() > 0.5
        except Exception as exc:
            print(f"[segment] 사람 자동 분리 실패: {type(exc).__name__}: {exc}")
            return None

    best = None
    size = 0
    for mask in masks:
        candidate = _clean(mask)
        area = int(candidate.sum())
        if size < area < candidate.size * 0.98:
            best, size = candidate, area
    return best


def _load_sam2():
    global _SAM, _SAM_FAILED
    with _LOCK:
        if _SAM is not None or _SAM_FAILED:
            return _SAM
        try:
            from ultralytics import SAM, settings
            settings.update({"runs_dir": "/tmp/ultralytics_runs"})     # 작업 폴더에 runs/ 가 생기지 않게
            _SAM = SAM(SAM2_WEIGHTS)          # 처음엔 가중치를 자동으로 받음
            print(f"[segment] SAM2 준비 완료 ({SAM2_WEIGHTS})")
        except Exception as e:                # 미설치 / 다운로드 실패 -> 이후 대체 방법 사용
            print(f"[segment] SAM2 사용 불가 -> 대체 방법 사용 ({type(e).__name__}: {e})")
            _SAM_FAILED = True
        return _SAM


def _sam2(img, point):
    sam = _load_sam2()
    if sam is None:
        return None
    try:
        w, h = img.size
        px, py = point
        res = sam(np.asarray(img)[:, :, ::-1], points=[[px * w, py * h]], labels=[1], verbose=False, save=False)
        masks = res[0].masks
        if masks is None or len(masks.data) == 0:
            return None
        data = masks.data.cpu().numpy() > 0.5          # (k, H, W)
        areas = data.reshape(len(data), -1).mean(1)
        ok = [i for i in range(len(data)) if areas[i] < 0.95] or list(range(len(data)))
        m = data[max(ok, key=lambda i: areas[i])]       # 화면 전체가 아닌 것 중 가장 큰 것
        if m.shape != (h, w):
            m = np.asarray(Image.fromarray(m.astype(np.uint8) * 255).resize((w, h), Image.NEAREST)) > 127
        return m
    except Exception as e:
        print(f"[segment] SAM2 분리 실패 -> 이번만 대체 방법 사용 ({type(e).__name__}: {e})")
        return None


def warmup():
    """서버 시작 때 SAM2 를 미리 불러 둠 (첫 클릭이 빨라짐)"""
    _load_sam2()


def _grabcut(img, point):
    try:
        import cv2
    except ImportError:
        return None
    a = np.asarray(img)[:, :, ::-1].copy()
    h, w = a.shape[:2]
    mask = np.zeros((h, w), np.uint8)
    rect = (int(w * 0.06), int(h * 0.06), int(w * 0.88), int(h * 0.88))
    bgd, fgd = np.zeros((1, 65), np.float64), np.zeros((1, 65), np.float64)
    cv2.grabCut(a, mask, rect, bgd, fgd, 5, cv2.GC_INIT_WITH_RECT)
    px, py = int(point[0] * w), int(point[1] * h)
    cv2.circle(mask, (px, py), max(3, min(h, w) // 40), cv2.GC_FGD, -1)
    cv2.grabCut(a, mask, None, bgd, fgd, 3, cv2.GC_INIT_WITH_MASK)
    return (mask == cv2.GC_FGD) | (mask == cv2.GC_PR_FGD)


def _border_color(img):
    a = np.asarray(img).astype(np.float32)
    border = np.concatenate([a[0], a[-1], a[:, 0], a[:, -1]])
    d = np.linalg.norm(a - np.median(border, 0), axis=-1)
    return d > max(30.0, np.percentile(d, 40))


def sam2_status():
    """ready: 불러옴 / available: 설치됨(첫 분리 때 불러옴) / failed: 불러오기 실패 / missing: 미설치"""
    if _SAM is not None:
        return "ready"
    if _SAM_FAILED:
        return "failed"
    try:
        import importlib.util
        return "available" if importlib.util.find_spec("ultralytics") else "missing"
    except Exception:
        return "missing"


def segment(img, point=None):
    """사진과 선택한 점을 받아 물체 마스크 한 장과 분리 방식 이름을 반환한다."""
    alpha = None
    rgb = img.convert("RGB")
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        channel = rgba.getchannel("A")
        rgb = Image.composite(rgb, Image.new("RGB", rgb.size, "white"), channel)
        pixels = np.asarray(channel)
        if (pixels < 128).mean() > 0.05:
            alpha = pixels >= 128

    if point is None:
        person = _person_mask(rgb)
        if person is not None:
            return person, "사람 자동 선택"
        if alpha is not None:
            return _clean(alpha), "투명 배경"

    click = point if point is not None else (0.5, 0.5)
    for name, fn in (("SAM2", _sam2), ("GrabCut", _grabcut)):
        mask = fn(rgb, click)
        if mask is not None and 0.02 < mask.mean() < 0.98:
            cleaned = _clean(mask)
            if cleaned.any():
                return cleaned, name
    if alpha is not None:
        return _clean(alpha), "투명 배경"
    return _clean(_border_color(rgb)), "테두리 색"
