/*
 * 기존 패턴 기반 레이턴시 보정 - 계산 코어 (순수 함수)
 *
 * 부호 규약 (모든 코드/테스트/문서 공통):
 *   rawError        = actualInputTime - targetTime
 *   rawError > 0    = Late   (판정 기준을 뒤로)
 *   rawError < 0    = Early  (판정 기준을 앞으로)
 *   effectiveTarget = targetTime + appliedOffset
 *   residualError   = rawError - appliedOffset
 *
 * 모든 시간 단위는 ms(number)다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.Calibration = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // 매직 넘버는 이름 있는 상수로 단일 출처에서 관리한다.
  var DEFAULT_WINDOW_MS = 150;
  var DEFAULT_MIN_SAMPLE_COUNT = 10;
  // 윈도우 경계는 포함(|rawError| <= window). 테스트로 고정한다.
  var WINDOW_BOUNDARY = 'inclusive';

  function assertFiniteNumber(value, name) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new TypeError(name + ' must be a finite number (ms)');
    }
  }

  /** 로그/표시용 숫자 포맷. 저장값 자체는 반올림하지 않는다. */
  function formatMs(value) {
    if (!Number.isFinite(value)) return String(value);
    return String(Math.round(value * 1000) / 1000);
  }

  /** 중앙값. 짝수 개일 때는 가운데 두 값의 산술 평균. */
  function median(values) {
    if (!Array.isArray(values) || values.length === 0) return NaN;
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    var mid = sorted.length >> 1;
    if (sorted.length % 2 === 1) return sorted[mid];
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }

  /** MAD(중앙값 절대 편차). spread 지표로 사용. */
  function medianAbsoluteDeviation(values) {
    if (!Array.isArray(values) || values.length === 0) return 0;
    var center = median(values);
    return median(values.map(function (v) { return Math.abs(v - center); }));
  }

  /** IQR(사분위 범위). 홀수 개일 때 중앙값은 상/하위 집합에서 제외한다. */
  function interquartileRange(values) {
    if (!Array.isArray(values) || values.length < 2) return 0;
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    var mid = sorted.length >> 1;
    var lower = sorted.slice(0, mid);
    var upper = sorted.length % 2 === 1 ? sorted.slice(mid + 1) : sorted.slice(mid);
    return median(upper) - median(lower);
  }

  /**
   * 적용 시점의 유일한 반올림 지점.
   * 저장되는 offset은 절대 반올림/절삭하지 않는다.
   */
  function toAppliedOffset(offset) {
    assertFiniteNumber(offset, 'offset');
    return Math.round(offset);
  }

  /** 보정 적용 후 판정에 사용하는 목표 시각. */
  function effectiveTargetTime(targetTime, offset) {
    assertFiniteNumber(targetTime, 'targetTime');
    return targetTime + toAppliedOffset(offset);
  }

  /** 보정 후 잔여 오차. appliedOffset은 이미 적용된(반올림된) 값이어야 한다. */
  function residualError(rawError, appliedOffset) {
    assertFiniteNumber(rawError, 'rawError');
    assertFiniteNumber(appliedOffset, 'appliedOffset');
    return rawError - appliedOffset;
  }

  function lanesCompatible(note, input) {
    if (typeof note.lane === 'number' && typeof input.lane === 'number') {
      return note.lane === input.lane;
    }
    return true; // 한쪽이라도 lane 정보가 없으면 레인 무관으로 취급
  }

  /**
   * 단계 3: 유효 윈도우 검사 + 1:1 매칭 + 오차 추출.
   * - 후보 쌍을 |rawError| 오름차순(동률은 note/input 인덱스)으로 그리디 확정.
   * - 노트/입력은 각각 한 번만 사용된다.
   * - 입력 없는 노트(miss)는 샘플에 넣지 않는다. 0 오차로 채우지 않는다.
   */
  function extractSamples(notes, inputs, windowMs) {
    assertFiniteNumber(windowMs, 'windowMs');
    if (windowMs < 0) throw new RangeError('windowMs must be >= 0');

    var sortedNotes = notes.slice().sort(function (a, b) { return a.time - b.time; });
    var candidates = [];
    var n;
    var i;

    for (n = 0; n < sortedNotes.length; n++) {
      for (i = 0; i < inputs.length; i++) {
        if (!lanesCompatible(sortedNotes[n], inputs[i])) continue;
        var rawError = inputs[i].time - sortedNotes[n].time;
        if (Math.abs(rawError) <= windowMs) {
          candidates.push({
            noteIndex: n,
            inputIndex: i,
            rawError: rawError,
            absError: Math.abs(rawError)
          });
        }
      }
    }

    candidates.sort(function (a, b) {
      return a.absError - b.absError ||
        a.noteIndex - b.noteIndex ||
        a.inputIndex - b.inputIndex;
    });

    var noteUsed = new Uint8Array(sortedNotes.length);
    var inputUsed = new Uint8Array(inputs.length);
    var matched = [];

    for (var c = 0; c < candidates.length; c++) {
      var candidate = candidates[c];
      if (noteUsed[candidate.noteIndex] || inputUsed[candidate.inputIndex]) continue;
      noteUsed[candidate.noteIndex] = 1;
      inputUsed[candidate.inputIndex] = 1;
      matched.push(candidate);
    }

    matched.sort(function (a, b) { return a.noteIndex - b.noteIndex; });

    var samples = matched.map(function (m) {
      var note = sortedNotes[m.noteIndex];
      var input = inputs[m.inputIndex];
      var sample = {
        noteId: String(note.id),
        targetTime: note.time,
        actualTime: input.time,
        rawError: m.rawError
      };
      if (typeof note.lane === 'number') sample.lane = note.lane;
      return sample;
    });

    // 입력 단위 배제 사유 분류 (사용자에게 투명하게 보여주기 위함)
    var hasCandidate = new Uint8Array(inputs.length);
    for (var k = 0; k < candidates.length; k++) hasCandidate[candidates[k].inputIndex] = 1;

    var noCandidateInputCount = 0; // 윈도우 밖 / 레인 불일치
    var unmatchedInputCount = 0;   // 후보였지만 이미 매칭된 노트와 경쟁에서 밀림(중복 입력 포함)

    for (i = 0; i < inputs.length; i++) {
      if (inputUsed[i]) continue;
      if (hasCandidate[i]) unmatchedInputCount++;
      else noCandidateInputCount++;
    }

    var missedNoteCount = 0;
    for (n = 0; n < sortedNotes.length; n++) {
      if (!noteUsed[n]) missedNoteCount++;
    }

    return {
      samples: samples,
      diagnostics: {
        analyzedInputCount: inputs.length,
        noteCount: sortedNotes.length,
        matchedCount: samples.length,
        rejectedCount: inputs.length - samples.length,
        noCandidateInputCount: noCandidateInputCount,
        unmatchedInputCount: unmatchedInputCount,
        missedNoteCount: missedNoteCount
      }
    };
  }

  /**
   * 플레이 기록으로 다음 패턴의 노트를 만든다 (순수 함수).
   * - 레인은 parentNotes 그대로 유지한다.
   * - 매칭된 sample이 있으면 해당 노트 시각을 actualTime으로 바꾼다.
   * - 입력이 없는 노트(miss)는 부모의 targetTime을 유지한다.
   * - endTime 밖은 clamp하고, (time, lane) 중복은 첫 항목만 남긴다.
   */
  function buildPatternNotes(parentNotes, samples, options) {
    if (!Array.isArray(parentNotes) || !Array.isArray(samples)) return [];

    var opts = options || {};
    var endTime = Number.isFinite(opts.endTime) ? opts.endTime : Infinity;
    var actualById = {};
    var i;

    for (i = 0; i < samples.length; i++) {
      var sample = samples[i];
      if (!sample || typeof sample.noteId !== 'string') continue;
      if (!Number.isFinite(sample.actualTime)) continue;
      actualById[sample.noteId] = sample.actualTime;
    }

    var collected = [];
    var used = {};

    for (i = 0; i < parentNotes.length; i++) {
      var parent = parentNotes[i];
      var hasInput = Object.prototype.hasOwnProperty.call(actualById, parent.id);
      var time = hasInput ? actualById[parent.id] : parent.time;
      if (!Number.isFinite(time)) time = parent.time;
      time = Math.max(0, Math.min(endTime, time));

      var lane = Number.isInteger(parent.lane) ? parent.lane : 0;
      var key = time + ':' + lane;
      if (used[key]) continue;
      used[key] = true;

      collected.push({ time: time, lane: lane });
    }

    collected.sort(function (a, b) { return a.time - b.time || a.lane - b.lane; });

    return collected.map(function (note, index) {
      return { id: 'g' + (index + 1), time: note.time, lane: note.lane };
    });
  }

  /**
   * 전체 파이프라인: 패턴 + 입력 -> CalibrationResult (+ 진단 정보).
   */
  function calibrate(pattern, options) {
    var opts = options || {};
    var windowMs = opts.windowMs === undefined ? DEFAULT_WINDOW_MS : opts.windowMs;
    var minSampleCount = opts.minSampleCount === undefined
      ? DEFAULT_MIN_SAMPLE_COUNT
      : opts.minSampleCount;

    if (!pattern || !Array.isArray(pattern.notes) || !Array.isArray(pattern.inputs)) {
      throw new TypeError('pattern.notes and pattern.inputs must be arrays');
    }
    assertFiniteNumber(windowMs, 'windowMs');
    if (windowMs < 0) throw new RangeError('windowMs must be >= 0');
    if (!Number.isInteger(minSampleCount) || minSampleCount < 1) {
      throw new RangeError('minSampleCount must be a positive integer');
    }

    pattern.notes.forEach(function (note, idx) {
      if (!note) throw new TypeError('notes[' + idx + '] is required');
      assertFiniteNumber(note.time, 'notes[' + idx + '].time');
      if (note.id === undefined) throw new TypeError('notes[' + idx + '].id is required');
    });
    pattern.inputs.forEach(function (input, idx) {
      if (!input) throw new TypeError('inputs[' + idx + '] is required');
      assertFiniteNumber(input.time, 'inputs[' + idx + '].time');
    });

    var extracted = extractSamples(pattern.notes, pattern.inputs, windowMs);
    var samples = extracted.samples;
    var errors = samples.map(function (s) { return s.rawError; });

    var offset = errors.length ? median(errors) : 0;
    var spread = medianAbsoluteDeviation(errors);
    var iqr = interquartileRange(errors);
    var reliable = samples.length >= minSampleCount;
    var residualMedian = errors.length
      ? median(errors.map(function (e) { return e - offset; }))
      : 0;

    var diagnostics = extracted.diagnostics;
    diagnostics.windowMs = windowMs;
    diagnostics.minSampleCount = minSampleCount;
    diagnostics.windowBoundary = WINDOW_BOUNDARY;
    diagnostics.log = '분석한 입력 수 ' + diagnostics.analyzedInputCount +
      ' / 매칭된 샘플 수 ' + samples.length +
      ' / 배제 수 ' + diagnostics.rejectedCount +
      ' / offset ' + formatMs(offset) + 'ms' +
      ' / spread(MAD) ' + formatMs(spread) + 'ms';

    return {
      // CalibrationResult
      offset: offset,
      appliedOffset: toAppliedOffset(offset),
      sampleCount: samples.length,
      rejectedCount: diagnostics.rejectedCount,
      spread: spread,
      reliable: reliable,
      // 추가 진단
      iqr: iqr,
      residualMedian: residualMedian,
      samples: samples,
      diagnostics: diagnostics
    };
  }

  return {
    DEFAULT_WINDOW_MS: DEFAULT_WINDOW_MS,
    DEFAULT_MIN_SAMPLE_COUNT: DEFAULT_MIN_SAMPLE_COUNT,
    WINDOW_BOUNDARY: WINDOW_BOUNDARY,
    median: median,
    medianAbsoluteDeviation: medianAbsoluteDeviation,
    interquartileRange: interquartileRange,
    toAppliedOffset: toAppliedOffset,
    effectiveTargetTime: effectiveTargetTime,
    residualError: residualError,
    extractSamples: extractSamples,
    buildPatternNotes: buildPatternNotes,
    calibrate: calibrate
  };
});
