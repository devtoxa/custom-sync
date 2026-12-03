# custom-sync — 레이턴시 보정 콘솔 & 낙하 노트 데모

기존 패턴을 그대로 플레이한 입력 데이터로 싱크 오프셋(`median(rawError)`)을 산출하는
시스템의 **HTML/JS/CSS 하네스**다. `AGENTS.md`의 파이프라인과 테스트 요구사항을 눈으로
확인하고, 실제 플레이 기록으로 커스텀 패턴을 쌓아 다시 플레이할 수 있다.

## 실행

```
index.html 을 브라우저로 열기
```

별도 빌드/서버가 필요 없다(클래식 스크립트). 테스트:

```
npm test
# 또는
node tests.js
```

현재 **28/28** 통과.

## 파일 구성

| 파일 | 역할 |
| --- | --- |
| `calibration.js` | 순수 계산 코어. 필터링, 1:1 매칭, 샘플 추출, 중앙값, spread, 패턴 노트 생성 |
| `tests.js` | `AGENTS.md` 6장 테스트 28개 (브라우저 + Node 공용) |
| `app.js` | 테스트 콘솔 UI (시나리오, 지표, 히스토그램, 노트 기어 뷰, 테스트) |
| `index.html` | 테스트 콘솔 화면 |
| `play.html` | 낙하 노트 데모 화면 (4레인) |
| `play.js` | 노트 낙하/판정/입력 수집/오디오/커스텀 패턴 저장 |
| `play.css` | 낙하 노트 데모 전용 스타일 |
| `styles.css` | 공통 다크 테마 스타일 |

## 핵심 규약 (AGENTS.md와 동일)

```
rawError        = actualInputTime - targetTime
rawError > 0    = Late
rawError < 0    = Early
effectiveTarget = targetTime + appliedOffset
residualError   = rawError - appliedOffset
```

- 윈도우 경계 포함: `|rawError| <= window`.
- 1:1 그리디 매칭 (`|rawError|` 최소 우선, 결정적).
- 같은 노트 중복 입력은 1개만 샘플링, 나머지는 `rejectedCount`.
- miss는 샘플에 넣지 않는다. **0 오차로 채우지 않는다.**
- 오프셋은 `median(rawError)`. 짝수 개는 가운데 두 값의 평균.
- 저장 offset은 반올림하지 않고, 적용 시점의 `toAppliedOffset()` 한 곳에서만 `Math.round`.
- 신뢰도는 `minSampleCount`(기본 10) 이상일 때 `reliable: true`.
- 레인은 양쪽에 있을 때 일치해야 매칭한다.
- 로그: `분석한 입력 수 / 매칭된 샘플 수 / 배제 수 / offset / spread`.

## 테스트 콘솔

- **노트 기어 뷰**가 페이지 맨 위에 있다.
  - 기준 패턴의 모든 노트는 점선, 매칭된 실제 입력은 색 노트(파랑 Early / 빨강 Late).
  - 입력이 없는 기준 노트(miss)는 **색 없이 빈 점선 외곽선만** 남긴다.
  - 높이는 플레이 페이지 스테이지와 같은 `min(64vh, 640px)`, 레인 폭 최대 70px, 1× 기본 속도.
  - 재생/일시정지, 스크럽, 1×/2×/4×, 기준 라벨.
  - **마지막 플레이 불러오기**로 `custom-sync:last-play`를 읽는다.
    기준은 오리지널일 수도, 커스텀 패턴일 수도 있다.
- 시나리오 생성기(테스트 데이터), 판정 윈도우/최소 샘플 설정, JSON 입력.
- offset, 적용 offset, 샘플/배제 수, MAD/IQR, 잔여 오차 중앙값.
- rawError 히스토그램, 매칭 샘플 표, 스펙 테스트 28개.

## 낙하 노트 데모

콘솔 상단의 **낙하 노트 플레이 ↗** 로 `play.html`을 열 수 있다.

- 4레인 **D F J K** 키 또는 화면 클릭/탭.
- 레인 폭 최대 70px, 낙하 `APPROACH_MS = 1200`, `target + offset` 시점에 판정선 도달.
- 낙하 노트는 레인과 무관하게 **흰색**으로 통일되어 있다. 레인 색은 리셉터/키 피드백에만 쓴다.
- 판정: Perfect ±30, Great ±65, Good ±110, Bad ±150, 그 밖은 Miss.
- 라이브 판정 카운트(P/G/G/B/M)와 ACC 오버레이(스테이지 78% 지점, 가운데).
- Web Audio 신디사이저: kick, snare, hat, bass, synth pad, piano.
  - 키 입력마다 레인별 피아노 키 사운드. 같은 레인은 같은 음.
  - 시작/키 입력은 사용자 제스처 이후에만 오디오 시작. 음소거 지원.
- 모드 메뉴: **오리지널 트랙** / **커스텀 패턴**.
  - 오리지널은 고정이며 절대 변하지 않는다.
  - 커스텀 패턴이 없으면 "오리지널을 먼저 플레이하세요" 빈 상태.

### 커스텀 패턴 (랜덤 아님)

플레이를 마치면 그 기록으로 새 커스텀 패턴이 **자동 저장**된다.

- 기준(부모)은 오리지널 또는 현재 플레이한 커스텀 패턴.
- 유효 샘플이 1개 이상일 때만 생성.
- **레인 구성은 부모 그대로**, 매칭된 노트의 시각만 실제 입력 시각으로 바뀐다.
- miss 노트는 부모의 목표 시각을 유지한다.
- 새 패턴은 라이브러리 맨 앞에 추가되고 커스텀 칩(탭)이 늘어난다.
- 결과 화면의 **새 변형 시작** 또는 칩 선택으로 즉시 플레이 가능.
- 커스텀 패턴을 플레이해 또 끝내면 `generation + 1` 자식이 쌓인다
  ("커스텀 패턴의 커스텀 패턴").
- 최대 60개, 활성/최신 항목을 보존하며 오래된 것부터 정리.

### 저장소

| 키 | 의미 |
| --- | --- |
| `custom-sync:offset` | 저장 offset (반올림 없음) |
| `custom-sync:muted` | 음소거 |
| `custom-sync:mode` | `original` / `custom` |
| `custom-sync:patterns` | 커스텀 패턴 배열 (최신순) |
| `custom-sync:active-pattern` | 활성 커스텀 id |
| `custom-sync:last-play` | 마지막 플레이 기록 |

> 이 데모는 하네스다. 오디오와 시각 효과는 게임 감각용이며,
> 오디오 출력/디바이스 지연 보정은 범위 밖이다.

## API

```js
const result = Calibration.calibrate(
  {
    notes: [{ id: 'n1', time: 1000, lane: 0 }],
    inputs: [{ time: 1012, lane: 0 }]
  },
  { windowMs: 150, minSampleCount: 10 }
);

result.offset          // median rawError (반올림 없음)
result.appliedOffset   // Math.round(offset)
result.sampleCount
result.rejectedCount
result.spread          // MAD
result.reliable
result.samples         // [{ noteId, targetTime, actualTime, rawError }]
result.diagnostics     // 배제 사유, 윈도우/최소 샘플, 로그 문자열
```

패턴 노트 생성(순수 함수):

```js
Calibration.buildPatternNotes(parentNotes, samples, { endTime: 22000 });
// 레인 유지, 매칭된 노트는 actualTime, miss는 parent.time 유지, 정렬/중복 제거
```

적용 헬퍼:

```js
Calibration.effectiveTargetTime(1000, 12); // 1012
Calibration.residualError(15, 12);         // 3
```

## 범위 밖

`AGENTS.md` 7장과 동일하게, 보정 전용 연습 패턴/메트로놈 전용 모드,
오디오·디바이스 지연 측정, 서버 프로필 동기화, 통계 대시보드, ML 보정은 구현하지 않았다.
현재 플레이 데모는 오리지널 트랙과 플레이 기록 파생 패턴을 쓰는 하네스다.
