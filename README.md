<p align="center"><img src="./soopjigi.svg" width="100%" alt="숲지기 · SoopJigi 1080p 라이브 영상 보정"></p>

<h1 align="center">숲지기 · SoopJigi · Beta 1</h1>

<p align="center"><a href="LICENSE"><img src="license-badge.svg" width="120" height="24" alt="MIT License"></a></p>

<p align="center">
  <strong>SOOP 라이브를 큰 화면에서도 선명하게, 빠른 움직임은 더 부드럽게.</strong><br>
  1920×1080 라이브 영상을 내 PC에서 보정하는 비공식 Chromium 확장 프로그램입니다.
</p>

<p align="center">
  <strong><a href="https://github.com/treer138/SoopJigi/releases/download/beta-1/SoopJigi-Beta-1.zip">↓ 숲지기 Beta 1 다운로드 (.zip)</a></strong>
  &nbsp; · &nbsp; <a href="https://github.com/treer138/SoopJigi/releases/tag/beta-1">릴리스 노트</a>
  &nbsp; · &nbsp; <a href="https://github.com/treer138/SoopJigi/releases/download/beta-1/SHA256SUMS.txt">SHA-256</a>
  &nbsp; · &nbsp; <a href="./PRIVACY.md">개인정보 처리</a>
</p>

| 화면 개선 | 자동 프레임 보간 | GPU 절약 모드 |
| :---: | :---: | :---: |
| 압축 잡음을 줄이고 창 크기에 맞춰 영상을 확대합니다. | 고주사율 화면에서 원본 프레임 사이의 움직임을 추정해 중간 화면을 그립니다. | 보정 해상도를 1080p로 제한해 게임과 방송을 함께 볼 때 GPU 부담을 줄입니다. |

<p align="center">
  <a href="#설치하기">설치</a> &nbsp; · &nbsp; <a href="#추천-설정">추천 설정</a> &nbsp; · &nbsp; <a href="#성능-확인">성능 확인</a> &nbsp; · &nbsp; <a href="#문제-해결">문제 해결</a> &nbsp; · &nbsp; <a href="#업데이트와-삭제">업데이트</a>
</p>

## 설치하기

> [!TIP]
> 숲지기는 압축을 풀면 바로 설치할 수 있어요. **`manifest.json`이 보이는 폴더**를 선택하세요.

### 1. 압축 풀기

[SoopJigi-Beta-1.zip](https://github.com/treer138/SoopJigi/releases/download/beta-1/SoopJigi-Beta-1.zip)을 내려받아 계속 보관할 위치에 풉니다. 브라우저가 이 폴더에서 파일을 읽으므로 설치 후에도 그대로 두세요.

```text
SoopJigi-Beta-1/          ← 브라우저에서 선택할 폴더
├── manifest.json
├── popup.html
├── enhance.js
├── webgpu.js
└── …
```

### 2. 브라우저에 등록하기

| 브라우저 | 주소창에 입력할 주소 |
| --- | --- |
| Chrome · 에고 라이트 | `chrome://extensions/` |
| Microsoft Edge | `edge://extensions/` |

1. 기존 숲지기가 있다면 중복 실행을 막기 위해 먼저 꺼 주세요.
2. 위 주소에서 **개발자 모드**를 켜고 **압축해제된 확장 프로그램을 로드** 또는 **Load unpacked**를 누릅니다.
3. 압축을 푼 폴더를 선택하고 목록에 **숲지기 Beta 1**이 표시되는지 확인합니다.
4. 브라우저 도구 모음에 숲지기를 고정하면 방송을 보면서 설정을 바꾸기 편합니다.

### 3. 첫 방송에서 확인하기

SOOP 라이브 탭을 새로고침하고 방송을 재생한 뒤 플레이어에서 **1080p**를 직접 선택하세요. 몇 초 후 같은 탭에서 숲지기 아이콘을 누릅니다.

- **영상 보정**이 보이면 화면 개선이 작동 중입니다.
- **화면 동기화**가 보이면 중간 프레임도 생성하고 있습니다.

> [!NOTE]
> 실제 영상이 1920×1080일 때 작동합니다. 창을 크게 해도 입력 해상도는 바뀌지 않습니다. 재생 시작과 화질 선택은 SOOP 플레이어에서 직접 하며, 공개판은 광고나 시청 권한을 변경하지 않습니다.

## 추천 설정

| 시청 환경 | 화면 개선 | 자동 프레임 보간 | GPU 절약 모드 |
| --- | :---: | :---: | :---: |
| **기본값** · 큰 화면으로 방송 감상 | 켜기 | 켜기 | 끄기 |
| 게임과 방송을 동시에 실행 | 켜기 | 켜기 | 켜기 |
| 빠른 자막이나 움직임에 잔상이 보일 때 | 켜기 | 끄기 | 끄기 |
| 노트북에서 발열이 심할 때 | 켜기 | 끄기 | 켜기 |

원본과 비교하려면 **화면 개선**을 잠시 꺼 보세요. 보간과 절약 모드도 함께 비활성화됩니다. 설정은 현재 브라우저에 저장되며 변경 직후에는 보정기가 다시 시작해 수치가 잠시 비어 있을 수 있습니다.

## 성능 확인

팝업 상단에는 처리 방식(`WebGPU` 또는 `WebGL 2`)과 출력 fps가 표시됩니다. 예를 들어 원본이 60 fps이고 화면이 120 Hz라면 두 원본 프레임 사이에 한 장씩 더 그릴 여지가 있습니다. 실제 출력은 GPU 여유와 브라우저의 화면 갱신 속도에 따라 달라집니다.

| 팝업 항목 | 읽는 방법 |
| --- | --- |
| 보정 해상도 | 화면에 그리는 영상의 크기입니다. 방송의 원본 해상도와 다를 수 있습니다. |
| 원본 누락 / 전체 | 측정 구간에서 브라우저가 표시하지 못한 원본 프레임 수와 전체 프레임 수입니다. |
| 보간 지연 추정 | 중간 프레임을 만들 때의 추정 지연입니다. 방송 송출부터 시청까지의 전체 지연과는 다릅니다. |
| GPU 처리 시간 | GPU가 보정 작업에 쓴 시간입니다. 측정이 지원되지 않으면 `–`로 표시됩니다. |

## 문제 해결

| 증상 | 먼저 확인할 사항 |
| --- | --- |
| 방송 대기 중 또는 1080p 대기 중 | 방송이 재생 중인 탭에서 팝업을 다시 열고 원본 해상도를 확인하세요. |
| 화면 동기화가 표시되지 않음 | 자동 프레임 보간이 켜졌는지, 화면 주사율이 원본 fps보다 높은지 확인하세요. |
| 화면 갱신 제한 또는 원본 재생 | 방송 탭을 화면 앞으로 가져오고 PIP를 종료하세요. 보호된 영상에서는 원본을 표시합니다. |
| 화면이 끊기거나 발열이 심함 | GPU 절약 모드를 켜고, 계속 끊기면 자동 프레임 보간을 꺼 보세요. |
| 확장을 로드할 수 없음 | ZIP을 완전히 풀고 `manifest.json`이 바로 안에 있는 폴더를 선택하세요. |

## 업데이트와 삭제

**업데이트** · 새 ZIP을 별도 위치에 풀어 기존 설치 폴더의 파일을 교체하세요. 확장 관리 화면에서 숲지기를 새로고침한 뒤 방송 탭도 새로고침합니다. 수동 설치판은 직접 업데이트해야 합니다.

**삭제** · 확장 관리 화면에서 숲지기를 제거하고 방송 탭을 새로고침한 뒤 설치 폴더를 삭제합니다.

## 권한과 문의

- `storage` 권한으로 세 가지 설정을 기기에 저장합니다. 실행 범위는 `play.sooplive.com`과 `play.sooplive.co.kr`의 HTTPS 페이지입니다.
- [문제 제보](https://github.com/treer138/SoopJigi/issues)에는 브라우저, GPU, 입력 해상도, 설정과 재현 순서를 적어 주세요. 계정 정보나 방송 화면, 채팅은 제외해 주세요.
- 영상 보정에는 AMD FidelityFX Super Resolution 1의 EASU와 RCAS를 수정한 코드가 포함됩니다.

SOOP이 제작하거나 후원하는 제품이 아닙니다. 서비스 이용 조건을 지켜 주세요.

[MIT 라이선스](LICENSE) · [외부 코드 고지](THIRD_PARTY_NOTICES.md) · [개인정보 처리](PRIVACY.md) · [AMD FSR 라이선스](LICENSE-FSR.txt) · [FullCheese 라이선스](LICENSE-FullCheese.txt) · [맨 위로 ↑](#숲지기--soopjigi--beta-1)
