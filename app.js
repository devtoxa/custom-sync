/* 테스트 콘솔 UI. 계산은 전부 calibration.js(순수 함수)에서 수행한다. */
(function () {
  'use strict';

  var Cal = window.Calibration;
  var Tests = window.CalibrationTests;
  var $ = function (id) { return document.getElementById(id); };

  var els = {
    noteCount: $('sNoteCount'),
    interval: $('sInterval'),
    bias: $('sBias'),
    jitter: $('sJitter'),
    miss: $('sMiss'),
    dup: $('sDup'),
    seed: $('sSeed'),
    windowMs: $('windowMs'),
    minSamples: $('minSamples'),
    dataArea: $('dataArea'),
    errorBox: $('errorBox'),
    status: $('status'),
    metrics: $('metrics'),
    logLine: $('logLine'),
    pipeline: $('pipeline'),
    histogram: $('histogram'),
    timingChart: $('timingChart'),
    btnGearPlay: $('btnGearPlay'),
    gearScrub: $('gearScrub'),
    gearTime: $('gearTime'),
    gearSpeed: $('gearSpeed'),
    gearReference: $('gearReference'),
    btnLoadLastPlay: $('btnLoadLastPlay'),
    sampleSummary: $('sampleSummary'),
    sampleBody: $('sampleBody'),
    testSummary: $('testSummary'),
    testList: $('testList')
  };

  var state = { notes: [], inputs: [], referenceLabel: '테스트 시나리오' };
  var lastResult = null;

  var CHART_MONO = 'ui-monospace, SFMono-Regular, Consolas, monospace';
  var GEAR_VIEW_MS = 1200;
  var gear = {
    notes: [],
    samples: [],
    viewStart: 0,
    viewEnd: 1,
    viewTime: 0,
    speed: 1,
    playing: false,
    raf: 0,
    lastFrame: 0
  };

  function getGearHeight() {
    var viewport = window.innerHeight || 800;
    return Math.max(420, Math.min(640, Math.round(viewport * 0.64)));
  }

  /* ---------- 유틸 ---------- */

  function readNumber(el, fallback) {
    if (!el || el.value === '') return fallback;
    var value = Number(el.value);
    return Number.isFinite(value) ? value : fallback;
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function signed(value, digits) {
    if (!Number.isFinite(value)) return '—';
    var d = digits || 0;
    if (Math.abs(value) < 0.5 * Math.pow(10, -d)) value = 0;
    var text = d ? value.toFixed(d) : String(Math.round(value));
    return (value > 0 ? '+' : '') + text;
  }

  function showError(message) {
    els.errorBox.textContent = message;
    els.errorBox.hidden = false;
  }

  function hideError() {
    els.errorBox.hidden = true;
    els.errorBox.textContent = '';
  }

  /* 결정적 테스트 데이터 생성을 위한 seed RNG (샘플 계산에는 사용하지 않음) */
  function mulberry32(seed) {
    var a = seed | 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ---------- 시나리오 생성 ---------- */

  function generateScenario() {
    var count = Math.round(clamp(readNumber(els.noteCount, 60), 1, 500));
    var interval = Math.max(60, readNumber(els.interval, 320));
    var bias = readNumber(els.bias, 12);
    var jitter = Math.max(0, readNumber(els.jitter, 16));
    var missRate = clamp(readNumber(els.miss, 0.05), 0, 0.9);
    var dupRate = clamp(readNumber(els.dup, 0.03), 0, 0.9);
    var seed = Math.round(readNumber(els.seed, 20261203));
    var rng = mulberry32(seed);

    var notes = [];
    var inputs = [];
    var start = 1000;

    for (var i = 0; i < count; i++) {
      var target = Math.round(start + i * interval);
      var lane = [0, 1, 2, 3, 2, 1, 0, 1][i % 8];
      notes.push({ id: 'n' + (i + 1), time: target, lane: lane });

      if (rng() < missRate) continue;

      var err = bias + (rng() * 2 - 1) * jitter;
      var inputTime = Math.round(target + err);
      inputs.push({ time: inputTime, lane: lane });

      // 키 반복/오토리피트를 흉내내는 중복 입력 (같은 노트에 1개만 샘플링됨)
      if (rng() < dupRate) {
        inputs.push({ time: inputTime + Math.round(2 + rng() * 6), lane: lane });
      }
    }

    inputs.sort(function (a, b) { return a.time - b.time; });

    state.notes = notes;
    state.inputs = inputs;
    state.referenceLabel = '테스트 시나리오';
    els.dataArea.value = JSON.stringify({ notes: notes, inputs: inputs }, null, 2);
    analyze();
  }

  /* ---------- 분석 ---------- */

  function analyze() {
    var windowMs = Math.max(0, readNumber(els.windowMs, Cal.DEFAULT_WINDOW_MS));
    var minSampleCount = Math.max(1, Math.round(readNumber(els.minSamples, Cal.DEFAULT_MIN_SAMPLE_COUNT)));
    var result;

    try {
      result = Cal.calibrate(state, {
        windowMs: windowMs,
        minSampleCount: minSampleCount
      });
    } catch (err) {
      showError('분석 실패: ' + (err && err.message ? err.message : err));
      return;
    }

    hideError();
    render(result);
  }

  /* ---------- 렌더링 ---------- */

  function metric(label, value, sub, tone) {
    return '<div class="metric' + (tone ? ' ' + tone : '') + '">' +
      '<div class="metric-label">' + label + '</div>' +
      '<div class="metric-value">' + value + '</div>' +
      '<div class="metric-sub">' + sub + '</div>' +
      '</div>';
  }

  function render(r) {
    lastResult = r;
    var d = r.diagnostics;
    var min = d.minSampleCount;

    if (r.reliable) {
      els.status.innerHTML = '<span class="pill ok">신뢰 가능</span>' +
        ' 유효 샘플 <strong>' + r.sampleCount + '</strong>개 ≥ 최소 ' + min + '개';
    } else {
      els.status.innerHTML = '<span class="pill warn">샘플 부족</span>' +
        ' 유효 샘플 <strong>' + r.sampleCount + '</strong>개 &lt; 최소 ' + min +
        '개 — 오프셋 확정 보류, 적용 비권장';
    }

    var preview = Cal.effectiveTargetTime(1000, r.offset);

    els.metrics.innerHTML = [
      metric(
        'offset (median)',
        signed(r.offset, 1) + ' <small>ms</small>',
        '저장값 · 반올림 없음' + (r.reliable ? '' : ' (잠정)'),
        'accent'
      ),
      metric(
        '적용 offset',
        signed(r.appliedOffset) + ' <small>ms</small>',
        '적용 예: 1000 → ' + preview + ' ms'
      ),
      metric(
        '유효 샘플',
        String(r.sampleCount),
        '최소 ' + min + '개' + (r.reliable ? ' 충족' : ' 미달')
      ),
      metric(
        '배제 입력',
        String(r.rejectedCount),
        '분석 ' + d.analyzedInputCount + '개 중'
      ),
      metric(
        'spread (MAD)',
        signed(r.spread, 1) + ' <small>ms</small>',
        'IQR ' + signed(r.iqr, 1) + ' ms'
      ),
      metric(
        '잔여 오차 중앙값',
        r.sampleCount ? signed(r.residualMedian, 1) + ' <small>ms</small>' : '—',
        '불변식: 0에 수렴해야 함',
        r.sampleCount && Math.abs(r.residualMedian) < 1e-9 ? 'ok' : 'warn'
      )
    ].join('');

    renderPipeline(r);
    renderSamples(r);
    drawHistogram(r);
    setupGear(r);
    els.logLine.textContent = d.log;

    if (els.gearReference) {
      els.gearReference.textContent = '기준: ' + (state.referenceLabel || '테스트 시나리오') +
        ' · ' + d.noteCount + ' notes';
    }
  }

  function pipeItem(label, value, note) {
    return '<div class="pipe-item">' +
      '<div class="k">' + label + '</div>' +
      '<div class="v">' + value + '</div>' +
      '<div class="n">' + note + '</div>' +
      '</div>';
  }

  function renderPipeline(r) {
    var d = r.diagnostics;
    var total = d.analyzedInputCount || 1;
    var matchedPct = (d.matchedCount / total) * 100;
    var rejectedPct = d.analyzedInputCount ? 100 - matchedPct : 0;

    els.pipeline.innerHTML =
      '<div class="split-bar" title="매칭 ' + d.matchedCount + ' / 배제 ' + d.rejectedCount + '">' +
        '<span class="seg matched" style="width:' + matchedPct + '%"></span>' +
        '<span class="seg rejected" style="width:' + rejectedPct + '%"></span>' +
      '</div>' +
      '<div class="pipe-grid">' +
        pipeItem('분석한 입력', d.analyzedInputCount, '노트 ' + d.noteCount + '개 기준') +
        pipeItem('매칭된 샘플', d.matchedCount, '1:1 매칭 · 윈도우 내') +
        pipeItem('배제된 입력', d.rejectedCount,
          '윈도우 밖/레인 불일치 ' + d.noCandidateInputCount +
          ' · 중복/경쟁 탈락 ' + d.unmatchedInputCount) +
        pipeItem('입력 없는 노트 (miss)', d.missedNoteCount, '0 오차로 채우지 않음') +
      '</div>';
  }

  function renderSamples(r) {
    var total = r.samples.length;
    els.sampleSummary.textContent = '전체 ' + total + '개' +
      (total > 200 ? ' · 최대 200개 표시' : '') + ' · rawError 원본 유지';

    if (!total) {
      els.sampleBody.innerHTML = '<tr><td colspan="7" class="empty">' +
        '매칭된 샘플이 없습니다. (miss는 0 오차로 채우지 않습니다)</td></tr>';
      return;
    }

    els.sampleBody.innerHTML = r.samples.slice(0, 200).map(function (sample, index) {
      var residual = Cal.residualError(sample.rawError, r.appliedOffset);
      var kind = sample.rawError > 0 ? 'late' : sample.rawError < 0 ? 'early' : 'perfect';
      var label = kind === 'late' ? 'Late' : kind === 'early' ? 'Early' : 'Perfect';
      var residualKind = residual > 0 ? 'late' : residual < 0 ? 'early' : 'perfect';

      return '<tr>' +
        '<td class="muted mono">' + (index + 1) + '</td>' +
        '<td class="mono">' + escapeHtml(sample.noteId) + '</td>' +
        '<td class="mono">' + sample.targetTime + '</td>' +
        '<td class="mono">' + sample.actualTime + '</td>' +
        '<td class="mono ' + kind + '">' + signed(sample.rawError, 1) + '</td>' +
        '<td class="mono ' + residualKind + '">' + signed(residual, 1) + '</td>' +
        '<td><span class="tag ' + kind + '">' + label + '</span></td>' +
        '</tr>';
    }).join('');
  }

  /* ---------- 히스토그램 ---------- */

  function roundRect(ctx, x, y, w, h, r) {
    var radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h);
    ctx.lineTo(x, y + h);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }

  function drawHistogram(r) {
    var canvas = els.histogram;
    if (!canvas) return;

    var rect = canvas.getBoundingClientRect();
    var width = Math.max(320, Math.round(rect.width || 640));
    var height = 210;
    var dpr = window.devicePixelRatio || 1;

    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.height = height + 'px';

    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    var pad = { top: 26, right: 16, bottom: 34, left: 42 };
    var plotW = width - pad.left - pad.right;
    var plotH = height - pad.top - pad.bottom;
    var errors = r.samples.map(function (s) { return s.rawError; });

    ctx.font = '11px ' + (getComputedStyle(document.body).fontFamily || 'sans-serif');
    ctx.fillStyle = '#8fa1b6';
    ctx.textAlign = 'center';

    if (!errors.length) {
      ctx.font = '13px system-ui, sans-serif';
      ctx.fillText('매칭된 샘플이 없습니다', width / 2, height / 2);
      return;
    }

    var minE = Math.min.apply(null, errors);
    var maxE = Math.max.apply(null, errors);
    if (maxE - minE < 1) {
      minE -= 5;
      maxE += 5;
    }
    var spanPad = (maxE - minE) * 0.08;
    minE -= spanPad;
    maxE += spanPad;

    var binCount = Math.max(7, Math.min(24, Math.ceil(Math.sqrt(errors.length) * 1.6)));
    var binWidth = (maxE - minE) / binCount;
    var bins = new Array(binCount).fill(0);

    errors.forEach(function (error) {
      var idx = Math.floor((error - minE) / binWidth);
      if (idx >= binCount) idx = binCount - 1;
      if (idx < 0) idx = 0;
      bins[idx] += 1;
    });

    var maxCount = Math.max.apply(null, [1].concat(bins));
    var xOf = function (value) {
      return pad.left + ((value - minE) / (maxE - minE)) * plotW;
    };
    var yOf = function (count) {
      return pad.top + plotH - (count / maxCount) * plotH;
    };

    // 축
    ctx.strokeStyle = 'rgba(143, 161, 182, 0.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad.left, pad.top);
    ctx.lineTo(pad.left, pad.top + plotH);
    ctx.lineTo(pad.left + plotW, pad.top + plotH);
    ctx.stroke();

    // 막대
    bins.forEach(function (count, idx) {
      if (!count) return;
      var start = minE + idx * binWidth;
      var end = start + binWidth;
      var center = (start + end) / 2;
      var bx = xOf(start) + 1;
      var bw = Math.max(2, xOf(end) - xOf(start) - 2);
      var by = yOf(count);

      ctx.fillStyle = center < 0
        ? 'rgba(90, 169, 255, 0.70)'
        : center > 0
          ? 'rgba(242, 161, 92, 0.70)'
          : 'rgba(67, 201, 138, 0.85)';
      roundRect(ctx, bx, by, bw, pad.top + plotH - by, 3);
      ctx.fill();
    });

    // 0 기준선
    if (minE <= 0 && maxE >= 0) {
      var zeroX = xOf(0);
      ctx.strokeStyle = 'rgba(232, 238, 246, 0.35)';
      ctx.beginPath();
      ctx.moveTo(zeroX, pad.top - 4);
      ctx.lineTo(zeroX, pad.top + plotH);
      ctx.stroke();
      ctx.fillStyle = '#8fa1b6';
      ctx.textAlign = 'center';
      ctx.fillText('0', zeroX, pad.top + plotH + 16);
    }

    // offset 선
    if (r.offset >= minE && r.offset <= maxE) {
      var offsetX = xOf(r.offset);
      ctx.strokeStyle = '#43c98a';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(offsetX, pad.top - 4);
      ctx.lineTo(offsetX, pad.top + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = '#43c98a';
      var alignRight = offsetX > width - 90;
      ctx.textAlign = alignRight ? 'right' : 'left';
      ctx.fillText('offset ' + signed(r.offset, 1), offsetX + (alignRight ? -6 : 6), pad.top - 9);
    }

    // 양 끝 눈금
    ctx.fillStyle = '#8fa1b6';
    ctx.textAlign = 'left';
    ctx.fillText(Math.round(minE) + 'ms', pad.left, pad.top + plotH + 16);
    ctx.textAlign = 'right';
    ctx.fillText(Math.round(maxE) + 'ms', pad.left + plotW, pad.top + plotH + 16);

    // 방향 캡션
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(90, 169, 255, 0.75)';
    ctx.fillText('← Early', pad.left, pad.top - 9);
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(242, 161, 92, 0.75)';
    ctx.fillText('Late →', pad.left + plotW, pad.top - 9);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#8fa1b6';
    ctx.fillText('count', 6, pad.top + 4);
  }

  /* ---------- 노트 기어 타이밍 뷰 ---------- */

  function setupGear(r) {
    cancelAnimationFrame(gear.raf);
    gear.notes = state.notes.slice();
    gear.samples = r.samples.slice();
    gear.playing = false;
    gear.lastFrame = 0;

    if (!gear.notes.length && !gear.samples.length) {
      gear.viewStart = 0;
      gear.viewEnd = 1;
      gear.viewTime = 0;
      drawGear();
      updateGearControls();
      return;
    }

    var minT = Infinity;
    var maxT = -Infinity;

    gear.notes.forEach(function (note) {
      if (!note || !Number.isFinite(note.time)) return;
      minT = Math.min(minT, note.time);
      maxT = Math.max(maxT, note.time);
    });

    gear.samples.forEach(function (sample) {
      minT = Math.min(minT, sample.targetTime, sample.actualTime);
      maxT = Math.max(maxT, sample.targetTime, sample.actualTime);
    });

    if (!Number.isFinite(minT)) {
      minT = 0;
      maxT = 1000;
    }

    gear.viewStart = Math.max(0, minT - GEAR_VIEW_MS);
    gear.viewEnd = Math.max(gear.viewStart + 1000, maxT + 400);
    gear.viewTime = gear.viewStart;
    gear.playing = true;

    drawGear();
    updateGearControls();
    gear.raf = requestAnimationFrame(tickGear);
  }

  function tickGear(timestamp) {
    if (!gear.playing) return;

    if (!gear.lastFrame) gear.lastFrame = timestamp;
    var delta = Math.min(80, timestamp - gear.lastFrame);
    gear.lastFrame = timestamp;
    gear.viewTime += delta * gear.speed;

    if (gear.viewTime >= gear.viewEnd) {
      gear.viewTime = gear.viewEnd;
      gear.playing = false;
    }

    drawGear();
    updateGearControls();

    if (gear.playing) {
      gear.raf = requestAnimationFrame(tickGear);
    }
  }

  function toggleGearPlay() {
    if (!gear.notes.length && !gear.samples.length) return;

    if (gear.playing) {
      gear.playing = false;
      cancelAnimationFrame(gear.raf);
    } else {
      if (gear.viewTime >= gear.viewEnd - 1) gear.viewTime = gear.viewStart;
      gear.playing = true;
      gear.lastFrame = 0;
      gear.raf = requestAnimationFrame(tickGear);
    }
    updateGearControls();
  }

  function scrubGear() {
    if (!gear.notes.length && !gear.samples.length) return;

    gear.playing = false;
    cancelAnimationFrame(gear.raf);

    var ratio = Number(els.gearScrub.value) / 1000;
    gear.viewTime = gear.viewStart + ratio * (gear.viewEnd - gear.viewStart);
    drawGear();
    updateGearControls();
  }

  function updateGearControls() {
    var hasData = gear.notes.length > 0 || gear.samples.length > 0;

    els.btnGearPlay.disabled = !hasData;
    els.gearScrub.disabled = !hasData;
    els.btnGearPlay.textContent = gear.playing ? '일시정지' : '재생';

    if (!hasData) {
      els.gearScrub.value = '0';
      els.gearTime.textContent = '—';
      return;
    }

    var span = Math.max(1, gear.viewEnd - gear.viewStart);
    var ratio = Math.max(0, Math.min(1, (gear.viewTime - gear.viewStart) / span));
    els.gearScrub.value = String(Math.round(ratio * 1000));
    els.gearTime.textContent = (Math.max(0, gear.viewTime) / 1000).toFixed(1) + 's';
  }

  function drawGear() {
    var canvas = els.timingChart;
    if (!canvas) return;

    var rect = canvas.getBoundingClientRect();
    var width = Math.max(320, Math.round(rect.width || 640));
    var height = getGearHeight();
    var dpr = window.devicePixelRatio || 1;

    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.height = height + 'px';

    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    var laneW = Math.min(70, (width - 32) / 4);
    var laneW4 = laneW * 4;
    var laneX = (width - laneW4) / 2;
    var topY = 46;
    var hitY = height - 64;
    var travel = hitY - topY;
    var yOf = function (time) {
      return hitY - ((time - gear.viewTime) / GEAR_VIEW_MS) * travel;
    };

    var bg = ctx.createLinearGradient(0, 0, 0, height);
    bg.addColorStop(0, '#0a0f16');
    bg.addColorStop(1, '#0d141d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.012)';
    ctx.fillRect(laneX, topY - 8, laneW4, hitY - topY + 16);

    for (var i = 0; i < 4; i++) {
      var x = laneX + i * laneW;
      if (i % 2 === 0) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.014)';
        ctx.fillRect(x, topY - 8, laneW, hitY - topY + 16);
      }
    }

    ctx.strokeStyle = 'rgba(143, 161, 182, 0.12)';
    ctx.lineWidth = 1;
    for (var b = 0; b <= 4; b++) {
      var boundaryX = laneX + b * laneW;
      ctx.beginPath();
      ctx.moveTo(boundaryX, topY - 8);
      ctx.lineTo(boundaryX, hitY + 8);
      ctx.stroke();
    }

    // 시간 그리드 (1초 간격)
    var gridStart = Math.floor((gear.viewTime - 1000) / 1000) * 1000;
    ctx.font = '10px ' + CHART_MONO;
    for (var t = gridStart; t <= gear.viewTime + GEAR_VIEW_MS; t += 1000) {
      if (t < 0) continue;
      var gridY = yOf(t);
      if (gridY < topY || gridY > hitY) continue;

      ctx.strokeStyle = t % 5000 === 0
        ? 'rgba(143, 161, 182, 0.14)'
        : 'rgba(143, 161, 182, 0.06)';
      ctx.beginPath();
      ctx.moveTo(laneX, gridY);
      ctx.lineTo(laneX + laneW4, gridY);
      ctx.stroke();

      ctx.fillStyle = '#8fa1b6';
      ctx.textAlign = 'right';
      ctx.fillText((t / 1000).toFixed(0) + 's', laneX - 8, gridY + 3);
    }

    // 판정 기준선 (점선)
    ctx.strokeStyle = 'rgba(232, 238, 246, 0.62)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(laneX, hitY);
    ctx.lineTo(laneX + laneW4, hitY);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = 'rgba(232, 238, 246, 0.55)';
    ctx.font = '10px ' + CHART_MONO;
    ctx.textAlign = 'left';
    ctx.fillText('HIT LINE', laneX, hitY - 9);

    // 방향 캡션
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(90, 169, 255, 0.8)';
    ctx.font = '11px ' + CHART_MONO;
    ctx.fillText('← 빠름 (Early)', laneX, topY - 18);

    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255, 107, 107, 0.85)';
    ctx.fillText('느림 (Late) →', laneX + laneW4, topY - 18);

    // 레인 라벨
    ctx.fillStyle = '#8fa1b6';
    ctx.font = '11px ' + CHART_MONO;
    ctx.textAlign = 'center';
    for (var l = 0; l < 4; l++) {
      ctx.fillText('L' + (l + 1), laneX + l * laneW + laneW / 2, height - 16);
    }

    if (!gear.notes.length && !gear.samples.length) {
      ctx.fillStyle = '#8fa1b6';
      ctx.font = '13px system-ui, sans-serif';
      ctx.fillText('기준 노트가 없습니다', width / 2, height / 2);
      return;
    }

    var sampleByNoteId = {};
    gear.samples.forEach(function (sample) {
      if (sample && typeof sample.noteId === 'string') {
        sampleByNoteId[sample.noteId] = sample;
      }
    });

    var referenceNotes = gear.notes.length
      ? gear.notes
      : gear.samples.map(function (sample) {
        return { id: sample.noteId, time: sample.targetTime, lane: sample.lane };
      });

    // 기준 노트는 항상 빈 점선으로 그린다.
    // 입력이 매칭된 노트만 실제 입력 색 노트를 추가로 그린다.
    referenceNotes.forEach(function (note, index) {
      var lane = Number.isInteger(note.lane) ? note.lane : index % 4;
      if (lane < 0 || lane > 3) lane = index % 4;

      var centerX = laneX + lane * laneW + laneW / 2;
      var targetY = yOf(note.time);
      var targetVisible = targetY > topY - 30 && targetY < height + 30;
      var sample = sampleByNoteId[note.id];
      var actualY = sample ? yOf(sample.actualTime) : null;
      var actualVisible = sample ? (actualY > topY - 30 && actualY < height + 30) : false;

      if (!targetVisible && !actualVisible) return;

      var isEarly = sample ? sample.rawError < 0 : false;
      var isLate = sample ? sample.rawError > 0 : false;
      var color = isEarly ? '#5aa9ff' : isLate ? '#ff6b6b' : '#43c98a';

      // target: 빈 점선 외곽선 (miss 포함)
      if (targetVisible) {
        var targetW = laneW - 16;
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = sample
          ? 'rgba(232, 238, 246, 0.55)'
          : 'rgba(143, 161, 182, 0.45)';
        ctx.lineWidth = 1.5;
        roundRect(ctx, centerX - targetW / 2, targetY - 7, targetW, 14, 5);
        ctx.stroke();
        ctx.restore();
      }

      // 입력이 없는 노트는 여기서 끝: 색/실제 노트를 그리지 않는다.
      if (!sample) return;

      // target과 실제 입력을 잇는 선
      if (targetVisible && actualVisible) {
        ctx.strokeStyle = isEarly
          ? 'rgba(90, 169, 255, 0.35)'
          : isLate
            ? 'rgba(255, 107, 107, 0.35)'
            : 'rgba(67, 201, 138, 0.4)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(centerX, targetY);
        ctx.lineTo(centerX, actualY);
        ctx.stroke();
      }

      // 실제 입력: 색 강조 노트
      if (actualVisible) {
        var noteW = laneW - 30;
        ctx.shadowColor = color;
        ctx.shadowBlur = 8;
        ctx.fillStyle = color;
        roundRect(ctx, centerX - noteW / 2, actualY - 5, noteW, 10, 4);
        ctx.fill();
        ctx.shadowBlur = 0;
      }

      // 판정선 근처에서 오차 강조
      if (Math.abs(note.time - gear.viewTime) < 170) {
        ctx.fillStyle = color;
        ctx.font = '10px ' + CHART_MONO;
        ctx.textAlign = 'center';
        ctx.fillText((sample.rawError > 0 ? '+' : '') + sample.rawError.toFixed(0) + 'ms',
          centerX, Math.min(targetY, actualY) - 12);
      }
    });
  }

  /* ---------- 테스트 ---------- */

  function renderTests() {
    var results = Tests.run();
    var passed = results.filter(function (r) { return r.passed; }).length;
    var allPassed = passed === results.length;

    els.testSummary.className = allPassed ? 'hint ok' : 'hint warn';
    els.testSummary.textContent = passed + '/' + results.length + ' 통과';

    els.testList.innerHTML = results.map(function (r) {
      return '<li class="' + (r.passed ? 'pass' : 'fail') + '">' +
        '<span class="mark">' + (r.passed ? '✓' : '✗') + '</span>' +
        '<div><div class="name">' + escapeHtml(r.name) + '</div>' +
        (r.passed ? '' : '<div class="detail">' + escapeHtml(r.message) + '</div>') +
        '</div></li>';
    }).join('');
  }

  /* ---------- JSON ---------- */

  function applyJson() {
    var parsed;
    try {
      parsed = JSON.parse(els.dataArea.value);
      if (!parsed || !Array.isArray(parsed.notes) || !Array.isArray(parsed.inputs)) {
        throw new Error('{ "notes": [...], "inputs": [...] } 형식이 필요합니다.');
      }
    } catch (err) {
      showError('JSON 오류: ' + (err && err.message ? err.message : err));
      return;
    }

    state.notes = parsed.notes;
    state.inputs = parsed.inputs;
    state.referenceLabel = 'JSON 입력';
    analyze();
  }

  function loadLastPlay() {
    var record;

    try {
      var raw = localStorage.getItem('custom-sync:last-play');
      if (!raw) {
        throw new Error('저장된 마지막 플레이가 없습니다. 낙하 노트 데모를 먼저 플레이하세요.');
      }
      record = JSON.parse(raw);
      if (!record || !Array.isArray(record.notes) || !Array.isArray(record.inputs)) {
        throw new Error('마지막 플레이 기록 형식이 올바르지 않습니다.');
      }
    } catch (err) {
      showError('마지막 플레이 불러오기 실패: ' + (err && err.message ? err.message : err));
      if (els.errorBox.scrollIntoView) {
        els.errorBox.scrollIntoView({ block: 'center' });
      }
      return;
    }

    state.notes = record.notes;
    state.inputs = record.inputs;
    state.referenceLabel = '마지막 플레이 · ' + (record.referenceLabel || 'REFERENCE');
    els.dataArea.value = JSON.stringify({ notes: state.notes, inputs: state.inputs }, null, 2);
    analyze();
  }

  /* ---------- 이벤트 ---------- */

  function bind() {
    $('btnGenerate').addEventListener('click', generateScenario);
    $('btnApplyJson').addEventListener('click', applyJson);
    $('btnRunTests').addEventListener('click', renderTests);

    // 콘솔에서 계산한 offset을 낙하 노트 데모로 넘긴다.
    $('playLink').addEventListener('click', function () {
      if (!lastResult) return;
      try {
        localStorage.setItem('custom-sync:offset', String(lastResult.offset));
      } catch (err) {
        /* 저장이 막힌 환경에서는 데모 기본값(0)을 사용한다. */
      }
    });

    els.btnGearPlay.addEventListener('click', toggleGearPlay);
    els.gearScrub.addEventListener('input', scrubGear);
    els.gearSpeed.addEventListener('change', function () {
      gear.speed = Number(els.gearSpeed.value) || 1;
      gear.lastFrame = 0;
    });
    els.btnLoadLastPlay.addEventListener('click', loadLastPlay);

    [els.windowMs, els.minSamples].forEach(function (el) {
      el.addEventListener('change', analyze);
    });

    var raf = 0;
    function redraw() {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(function () {
        if (!lastResult) return;
        drawHistogram(lastResult);
        drawGear();
      });
    }

    window.addEventListener('resize', redraw);

    // 카드 폭이 바뀌면(레이아웃 전환, 사이드바 접힘 등) 캔버스 비트맵도 다시 맞춘다.
    if (typeof ResizeObserver === 'function') {
      var observer = new ResizeObserver(redraw);
      observer.observe(els.histogram);
      observer.observe(els.timingChart);
    }
  }

  function init() {
    bind();
    generateScenario();
    renderTests();
  }

  init();
})();
