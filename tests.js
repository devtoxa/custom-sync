/*
 * AGENTS.md 6장의 최소 테스트 요구사항을 고정한다.
 * 브라우저: window.CalibrationTests.run()
 * Node:     node tests.js
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./calibration.js'));
  } else {
    root.CalibrationTests = factory(root.Calibration);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Cal) {
  'use strict';

  function assert(condition, message) {
    if (!condition) throw new Error(message || 'assertion failed');
  }

  function assertEqual(actual, expected, label) {
    if (!Object.is(actual, expected)) {
      throw new Error((label ? label + ': ' : '') +
        'expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
    }
  }

  function fill(count, value) {
    var arr = [];
    for (var i = 0; i < count; i++) arr.push(value);
    return arr;
  }

  function mean(values) {
    return values.reduce(function (sum, v) { return sum + v; }, 0) / values.length;
  }

  /** notes[i].time = 1000 + i*500, inputs[i] = note.time + errors[i] */
  function makePattern(errors) {
    var notes = [];
    var inputs = [];
    errors.forEach(function (err, i) {
      var time = 1000 + i * 500;
      notes.push({ id: 'n' + (i + 1), time: time, lane: 0 });
      if (err !== null && err !== undefined) inputs.push({ time: time + err, lane: 0 });
    });
    return { notes: notes, inputs: inputs };
  }

  var cases = [
    {
      name: '전 입력 Late(+10ms) → offset +10',
      run: function () {
        var r = Cal.calibrate(makePattern(fill(10, 10)));
        assertEqual(r.offset, 10);
        assertEqual(r.sampleCount, 10);
        assertEqual(r.reliable, true);
      }
    },
    {
      name: '전 입력 Early(-10ms) → offset -10',
      run: function () {
        var r = Cal.calibrate(makePattern(fill(10, -10)));
        assertEqual(r.offset, -10);
        assertEqual(r.sampleCount, 10);
      }
    },
    {
      name: '전 입력 Perfect → offset 0',
      run: function () {
        var r = Cal.calibrate(makePattern(fill(10, 0)));
        assertEqual(r.offset, 0);
        assertEqual(r.spread, 0);
      }
    },
    {
      name: 'Late/Early 혼합 분포에서 평균이 아닌 중앙값 선택',
      run: function () {
        var errors = [-20, -10, 0, 10, 60];
        var r = Cal.calibrate(makePattern(errors), { minSampleCount: 5 });
        assertEqual(r.offset, 0);
        assertEqual(mean(errors), 8);
        assert(r.offset !== mean(errors), 'offset must not equal mean');
      }
    },
    {
      name: '짝수 샘플 수의 중앙값 정의(가운데 두 값의 평균)',
      run: function () {
        var r = Cal.calibrate(makePattern([0, 10]), { minSampleCount: 2 });
        assertEqual(r.offset, 5);
      }
    },
    {
      name: '윈도우 경계값 +window는 포함',
      run: function () {
        var r = Cal.calibrate(
          { notes: [{ id: 'n1', time: 1000 }], inputs: [{ time: 1100 }] },
          { windowMs: 100 }
        );
        assertEqual(r.sampleCount, 1);
        assertEqual(r.offset, 100);
      }
    },
    {
      name: '윈도우 경계값 +window 초과는 배제',
      run: function () {
        var r = Cal.calibrate(
          { notes: [{ id: 'n1', time: 1000 }], inputs: [{ time: 1101 }] },
          { windowMs: 100 }
        );
        assertEqual(r.sampleCount, 0);
        assertEqual(r.rejectedCount, 1);
        assertEqual(r.diagnostics.noCandidateInputCount, 1);
      }
    },
    {
      name: '윈도우 경계값 -window는 포함, 초과는 배제',
      run: function () {
        var inside = Cal.calibrate(
          { notes: [{ id: 'n1', time: 1000 }], inputs: [{ time: 900 }] },
          { windowMs: 100 }
        );
        var outside = Cal.calibrate(
          { notes: [{ id: 'n1', time: 1000 }], inputs: [{ time: 899 }] },
          { windowMs: 100 }
        );
        assertEqual(inside.sampleCount, 1);
        assertEqual(inside.offset, -100);
        assertEqual(outside.sampleCount, 0);
      }
    },
    {
      name: '같은 노트 중복 입력은 1개만 샘플링(가장 가까운 입력)',
      run: function () {
        var r = Cal.calibrate({
          notes: [{ id: 'n1', time: 1000 }],
          inputs: [{ time: 995 }, { time: 1002 }]
        });
        assertEqual(r.sampleCount, 1);
        assertEqual(r.rejectedCount, 1);
        assertEqual(r.samples[0].rawError, 2);
      }
    },
    {
      name: '노트 없는 입력은 샘플에서 배제',
      run: function () {
        var r = Cal.calibrate({
          notes: [{ id: 'n1', time: 1000 }],
          inputs: [{ time: 1000 }, { time: 5000 }]
        });
        assertEqual(r.sampleCount, 1);
        assertEqual(r.rejectedCount, 1);
        assertEqual(r.diagnostics.noCandidateInputCount, 1);
      }
    },
    {
      name: '입력 없는 노트(miss)는 샘플에 포함되지 않음',
      run: function () {
        var r = Cal.calibrate({
          notes: [{ id: 'n1', time: 1000 }, { id: 'n2', time: 2000 }],
          inputs: [{ time: 1050 }]
        });
        assertEqual(r.sampleCount, 1);
        assertEqual(r.diagnostics.missedNoteCount, 1);
        // miss를 0 오차로 채웠다면 offset은 25가 된다.
        assertEqual(r.offset, 50);
        assert(r.offset !== 25, 'miss must not be treated as 0ms');
      }
    },
    {
      name: '샘플 부족 시 reliable: false',
      run: function () {
        var nine = Cal.calibrate(makePattern(fill(9, 10)));
        var ten = Cal.calibrate(makePattern(fill(10, 10)));
        assertEqual(nine.sampleCount, 9);
        assertEqual(nine.reliable, false);
        assertEqual(ten.reliable, true);
      }
    },
    {
      name: '잔여 오차(rawError - offset)의 중앙값이 0 (불변식)',
      run: function () {
        var errors = [13, -7, 22, -4, 9];
        var r = Cal.calibrate(makePattern(errors), { minSampleCount: 5 });
        assertEqual(r.offset, 9);
        assertEqual(r.residualMedian, 0);
        var residuals = errors.map(function (e) { return e - r.offset; });
        assertEqual(Cal.median(residuals), 0);
        assertEqual(r.sampleCount, 5);
      }
    },
    {
      name: 'spread(MAD)와 IQR 계산',
      run: function () {
        var r = Cal.calibrate(makePattern([-30, -10, 10, 30]), { minSampleCount: 4 });
        assertEqual(r.offset, 0);
        assertEqual(r.spread, 20);
        assertEqual(r.iqr, 40);
      }
    },
    {
      name: '레인이 다르면 매칭하지 않음',
      run: function () {
        var mismatch = Cal.calibrate({
          notes: [{ id: 'n1', time: 1000, lane: 1 }],
          inputs: [{ time: 1000, lane: 2 }]
        });
        var match = Cal.calibrate({
          notes: [{ id: 'n1', time: 1000, lane: 1 }],
          inputs: [{ time: 1000, lane: 1 }]
        });
        var agnostic = Cal.calibrate({
          notes: [{ id: 'n1', time: 1000 }],
          inputs: [{ time: 1000, lane: 3 }]
        });
        assertEqual(mismatch.sampleCount, 0);
        assertEqual(mismatch.diagnostics.noCandidateInputCount, 1);
        assertEqual(match.sampleCount, 1);
        assertEqual(agnostic.sampleCount, 1);
      }
    },
    {
      name: 'rejectedCount = 분석 입력 수 - 매칭 샘플 수',
      run: function () {
        var r = Cal.calibrate({
          notes: [{ id: 'n1', time: 1000 }, { id: 'n2', time: 2000 }],
          inputs: [{ time: 1006 }, { time: 1009 }, { time: 2300 }]
        });
        assertEqual(r.sampleCount, 1);
        assertEqual(r.rejectedCount, 2);
        assertEqual(r.diagnostics.unmatchedInputCount, 1);
        assertEqual(r.diagnostics.noCandidateInputCount, 1);
        assertEqual(r.rejectedCount, r.diagnostics.analyzedInputCount - r.sampleCount);
      }
    },
    {
      name: '동일 입력에 대해 결정적(재현 가능) 결과',
      run: function () {
        var pattern = makePattern([5, -8, 12, 3, 0, 17, -20, 8, 1, 9]);
        var a = JSON.stringify(Cal.calibrate(pattern));
        var b = JSON.stringify(Cal.calibrate(pattern));
        assertEqual(a, b);
      }
    },
    {
      name: 'offset은 반올림하지 않고 저장, 적용 시점에만 Math.round',
      run: function () {
        assertEqual(Cal.toAppliedOffset(10.4), 10);
        assertEqual(Cal.toAppliedOffset(10.5), 11);
        assertEqual(Cal.toAppliedOffset(-10.5), -10); // Math.round: .5는 +∞ 방향
        assertEqual(Cal.toAppliedOffset(-10.6), -11);

        var r = Cal.calibrate(makePattern([10, 11]), { minSampleCount: 2 });
        assertEqual(r.offset, 10.5);
        assertEqual(r.appliedOffset, 11);
        assertEqual(Cal.effectiveTargetTime(1000, r.offset), 1011);
        assertEqual(Cal.residualError(10, r.appliedOffset), -1);
      }
    },
    {
      name: '입력 노트가 정렬되어 있지 않아도 로드 시 1회 정렬',
      run: function () {
        var r = Cal.calibrate({
          notes: [{ id: 'n2', time: 2000 }, { id: 'n1', time: 1000 }],
          inputs: [{ time: 1005 }, { time: 2005 }]
        });
        assertEqual(r.sampleCount, 2);
        assertEqual(r.samples[0].targetTime, 1000);
        assertEqual(r.samples[1].targetTime, 2000);
      }
    },
    {
      name: '윈도우 크기는 옵션에서 참조(하드코딩 아님)',
      run: function () {
        var pattern = makePattern(fill(10, 60));
        assertEqual(Cal.calibrate(pattern, { windowMs: 50 }).sampleCount, 0);
        assertEqual(Cal.calibrate(pattern, { windowMs: 100 }).sampleCount, 10);
      }
    },
    {
      name: '겹치는 후보에서 |rawError| 최소 우선 그리디 1:1 매칭',
      run: function () {
        var r = Cal.calibrate({
          notes: [{ id: 'a', time: 1000 }, { id: 'b', time: 1100 }],
          inputs: [{ time: 1005 }, { time: 1040 }]
        });
        assertEqual(r.sampleCount, 2);
        var a = r.samples.filter(function (s) { return s.noteId === 'a'; })[0];
        var b = r.samples.filter(function (s) { return s.noteId === 'b'; })[0];
        assertEqual(a.actualTime, 1005);
        assertEqual(b.actualTime, 1040);
      }
    },
    {
      name: '로그에 분석/매칭/배제/offset/spread가 남는다',
      run: function () {
        var r = Cal.calibrate(makePattern(fill(10, 5)));
        assert(r.diagnostics.log.indexOf('분석한 입력 수 10') !== -1, 'missing analyzed count');
        assert(r.diagnostics.log.indexOf('매칭된 샘플 수 10') !== -1, 'missing sample count');
        assert(r.diagnostics.log.indexOf('배제 수 0') !== -1, 'missing rejected count');
        assert(r.diagnostics.log.indexOf('offset 5ms') !== -1, 'missing offset');
        assert(r.diagnostics.log.indexOf('spread(MAD)') !== -1, 'missing spread');
      }
    },
    {
      name: '최소 샘플 수 옵션을 변경할 수 있다',
      run: function () {
        var pattern = makePattern([10, 10, 10]);
        assertEqual(Cal.calibrate(pattern, { minSampleCount: 3 }).reliable, true);
        assertEqual(Cal.calibrate(pattern, { minSampleCount: 4 }).reliable, false);
      }
    },
    {
      name: '커스텀 패턴: 매칭 입력은 actualTime, miss는 targetTime 유지',
      run: function () {
        var parent = [
          { id: 'a', time: 1000, lane: 0 },
          { id: 'b', time: 2000, lane: 1 },
          { id: 'c', time: 3000, lane: 2 }
        ];
        var notes = Cal.buildPatternNotes(parent, [
          { noteId: 'a', actualTime: 1012, rawError: 12, lane: 0 },
          { noteId: 'c', actualTime: 2985, rawError: -15, lane: 2 }
        ], { endTime: 22000 });

        assertEqual(notes.length, 3);
        assertEqual(notes[0].time, 1012);
        assertEqual(notes[0].lane, 0);
        assertEqual(notes[1].time, 2000);
        assertEqual(notes[1].lane, 1);
        assertEqual(notes[2].time, 2985);
        assertEqual(notes[2].lane, 2);
      }
    },
    {
      name: '커스텀 패턴: 입력이 없으면 부모 시각/레인 그대로',
      run: function () {
        var parent = [
          { id: 'a', time: 1000, lane: 3 },
          { id: 'b', time: 1500, lane: 0 }
        ];
        var notes = Cal.buildPatternNotes(parent, []);

        assertEqual(notes.length, 2);
        assertEqual(notes[0].time, 1000);
        assertEqual(notes[0].lane, 3);
        assertEqual(notes[1].time, 1500);
        assertEqual(notes[1].lane, 0);
      }
    },
    {
      name: '커스텀 패턴: 시간순 정렬, 새 ID, (time,lane) 중복 제거',
      run: function () {
        var notes = Cal.buildPatternNotes(
          [{ id: 'a', time: 2000, lane: 0 }, { id: 'b', time: 1000, lane: 1 }],
          [
            { noteId: 'a', actualTime: 1000, rawError: -1000, lane: 0 },
            { noteId: 'b', actualTime: 1000, rawError: 0, lane: 1 }
          ]
        );

        assertEqual(notes.length, 2);
        assertEqual(notes[0].time, 1000);
        assertEqual(notes[0].lane, 0);
        assertEqual(notes[1].time, 1000);
        assertEqual(notes[1].lane, 1);
        assertEqual(notes[0].id, 'g1');
        assertEqual(notes[1].id, 'g2');

        var deduped = Cal.buildPatternNotes(
          [{ id: 'a', time: 1000, lane: 0 }, { id: 'b', time: 1000, lane: 0 }],
          []
        );
        assertEqual(deduped.length, 1);
      }
    },
    {
      name: '커스텀 패턴: endTime 밖 입력은 clamp',
      run: function () {
        var notes = Cal.buildPatternNotes(
          [{ id: 'a', time: 1000, lane: 0 }],
          [{ noteId: 'a', actualTime: 99999, rawError: 98999, lane: 0 }],
          { endTime: 22000 }
        );
        assertEqual(notes[0].time, 22000);
      }
    },
    {
      name: '커스텀 패턴: 같은 입력/부모는 항상 같은 노트(랜덤 없음)',
      run: function () {
        var parent = [
          { id: 'a', time: 1000, lane: 0 },
          { id: 'b', time: 2000, lane: 1 }
        ];
        var samples = [{ noteId: 'a', actualTime: 1010, rawError: 10, lane: 0 }];
        var first = JSON.stringify(Cal.buildPatternNotes(parent, samples));
        var second = JSON.stringify(Cal.buildPatternNotes(parent, samples));
        assertEqual(first, second);
      }
    }
  ];

  function run() {
    var results = [];
    for (var i = 0; i < cases.length; i++) {
      var testCase = cases[i];
      try {
        testCase.run();
        results.push({ name: testCase.name, passed: true });
      } catch (err) {
        results.push({
          name: testCase.name,
          passed: false,
          message: err && err.message ? err.message : String(err)
        });
      }
    }
    return results;
  }

  // Node에서 직접 실행할 때만 콘솔 리포트
  if (typeof module === 'object' && module.exports && require.main === module) {
    var results = run();
    var passed = results.filter(function (r) { return r.passed; }).length;

    results.forEach(function (r) {
      console.log((r.passed ? 'PASS' : 'FAIL') + ' ' + r.name);
      if (!r.passed) console.log('     → ' + r.message);
    });
    console.log('\n' + passed + '/' + results.length + ' passed');
    if (passed !== results.length) process.exitCode = 1;
  }

  return { run: run, cases: cases };
});
