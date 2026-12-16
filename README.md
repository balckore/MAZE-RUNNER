# MAZE RUNNER

사진 속 사람이나 사물의 윤곽으로 2D 미로를 만드는 캡스톤디자인 웹 서비스다. 사진을 찍거나 불러온 뒤 난이도와 벽 재질을 선택할 수 있다. 정답 경로 보기, 일반·안개 모드, 완주 기록 저장을 지원한다.

## 1. 모델 가중치 준비

아래 Ultralytics 공식 가중치 두 개를 내려받아 `server.py`와 같은 폴더에 원래 파일명으로 저장한다.

| 파일 | 용도 |
| --- | --- |
| [yolo11n-seg.pt](https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11n-seg.pt) | 사진 속 사람 자동 분리 |
| [sam2.1_b.pt](https://github.com/ultralytics/assets/releases/download/v8.3.0/sam2.1_b.pt) | 클릭한 물체 분리 |

Windows PowerShell에서는 프로젝트 폴더에서 다음 명령으로 받을 수 있다.

```powershell
curl.exe -fL --retry 2 -o yolo11n-seg.pt https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11n-seg.pt
curl.exe -fL --retry 2 -o sam2.1_b.pt https://github.com/ultralytics/assets/releases/download/v8.3.0/sam2.1_b.pt
```

## 2. Docker로 실행

Docker Desktop을 켜고 NVIDIA GPU가 Docker에 연결된 환경에서 실행한다. 현재 Compose 설정은 NVIDIA GPU를 요청하며, 프로젝트 폴더를 컨테이너의 `/work`에 연결한다.

```powershell
docker compose -f docker-compose.style.yml build web
docker compose -f docker-compose.style.yml up web
```

브라우저에서 [http://localhost:8000](http://localhost:8000)에 접속한다. 이미지를 불러와 난이도를 고르고 미로를 생성한다. 같은 화면에서 정답을 확인하거나 게임을 시작할 수 있다.

`Ctrl+C`를 눌러 실행을 멈출 수 있다. 컨테이너를 정리하려면 다음 명령을 실행한다.

```powershell
docker compose -f docker-compose.style.yml down
```

## 프로젝트 구성

| 경로 | 역할 |
| --- | --- |
| `server.py` | 사진 업로드와 미로 생성 API, 난이도 설정, 경로 보정 |
| `segment.py` | YOLO11·SAM 2.1을 이용한 대상 분리 |
| `maze_synth.py` | 미로 통로 생성과 BFS 정답 경로 탐색 |
| `web/` | 미로 화면, 16×16 타일 재질, 게임 플레이와 기록 저장 |
| `Dockerfile.style`, `docker-compose.style.yml`, `requirements.txt` | Docker 빌드와 웹 서비스 실행 설정 |

저장한 미로와 완주 기록은 브라우저의 IndexedDB에 보관된다.
