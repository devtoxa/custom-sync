/*
 * 낙하 노트 데모 (4레인)
 *
 * - 노트는 위에서 아래로 떨어지고, 판정선에서 입력을 받는다.
 * - 판정과 화면 위치는 effectiveTarget = target + appliedOffset 을 따른다.
 * - 저장 offset은 반올림하지 않고, 적용 시점에만 Cal.toAppliedOffset()으로 반올림한다.
 * - miss는 샘플에 넣지 않는다. 플레이 후 Calibration.calibrate()로 배관을 다시 확인한다.
 */
(function () {
  'use strict';

  var Cal = window.Calibration;
  var $ = function (id) { return document.getElementById(id); };

  var CODE_TO_LANE = { KeyD: 0, KeyF: 1, KeyJ: 2, KeyK: 3 };
  var LANES = [
    { key: 'D', color: '#5aa9ff', glow: 'rgba(90, 169, 255, 0.55)' },
    { key: 'F', color: '#43c98a', glow: 'rgba(67, 201, 138, 0.55)' },
    { key: 'J', color: '#f0b429', glow: 'rgba(240, 180, 41, 0.55)' },
    { key: 'K', color: '#f2a15c', glow: 'rgba(242, 161, 92, 0.55)' }
  ];
  var NOTE_COLOR = '#ffffff';
  var NOTE_GLOW = 'rgba(255, 255, 255, 0.55)';

  var STEP_MS = 250;              // 120 BPM 기준 8분음표
  var CHART_START_MS = 2000;      // 첫 노트까지의 차트 시간
  var APPROACH_MS = 1200;         // 낙하 속도: 기존 1800ms 대비 1.5배
  var LANE_WIDTH_MAX = 70;        // 레인 폭 상한: 기존 140의 절반
  var HIT_WINDOW_MS = Cal.DEFAULT_WINDOW_MS; // 150ms, calibration.js와 단일 출처
  var PERFECT_MS = 30;
  var GREAT_MS = 65;
  var GOOD_MS = 110;
  var COUNTDOWN_MS = 1800;
  var END_PAD_MS = 1200;
  var MIN_SAMPLE_COUNT = Cal.DEFAULT_MIN_SAMPLE_COUNT;
  var OFFSET_STORAGE_KEY = 'custom-sync:offset';
  var SCORE = { perfect: 1000, great: 700, good: 400, bad: 100 };
  var LANE_PITCHES = [72, 74, 76, 79]; // C5, D5, E5, G5
  var BAR_MS = 2000;
  var MUSIC_LOOKAHEAD_SEC = 0.25;
  var MUTE_STORAGE_KEY = 'custom-sync:muted';
  var MODE_STORAGE_KEY = 'custom-sync:mode';
  var PATTERNS_STORAGE_KEY = 'custom-sync:patterns';
  var ACTIVE_PATTERN_KEY = 'custom-sync:active-pattern';
  var LAST_PLAY_STORAGE_KEY = 'custom-sync:last-play';
  var MAX_PATTERNS = 60;
  var TRACK_END_MS = 22000;
  var FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Malgun Gothic", sans-serif';
  var MONO = 'ui-monospace, SFMono-Regular, Consolas, monospace';

  var PATTERNS = [
    [0, 1, 2, 3, 2, 1, 2, 3],
    [3, 2, 1, 0, 1, 2, 1, 0],
    [0, 3, 1, 2, 0, 2, 1, 3],
    [1, 2, 0, 3, 2, 1, 3, 0],
    [0, 1, 2, 3, 0, 1, 2, 3],
    [3, 0, 2, 1, 3, 0, 2, 1]
  ];

  function buildOriginalChart() {
    var notes = [];
    var bars = 10;
    var id = 0;

    for (var bar = 0; bar < bars; bar++) {
      var pattern = PATTERNS[bar % PATTERNS.length];

      for (var step = 0; step < 8; step++) {
        // 4마디마다 후반부를 쉬어 가며 숨을 고른다.
        if (bar % 4 === 3 && step >= 4) continue;

        var lane = pattern[step];
        var time = CHART_START_MS + bar * 8 * STEP_MS + step * STEP_MS;
        notes.push({ id: 'pn' + (++id), time: time, lane: lane });

        // 마디 시작에 가끔 2개 동시 노트
        if (step === 0 && bar % 4 === 0) {
          notes.push({ id: 'pn' + (++id), time: time, lane: (lane + 2) % 4 });
        }
      }
    }

    notes.sort(function (a, b) { return a.time - b.time; });
    return notes;
  }

  /* ---------- 플레이 기록 기반 커스텀 패턴 라이브러리 ---------- */

  var patternCounter = 0;
  var library = [];
  var mode = 'original';
  var activePatternId = null;
  var lastVariation = null;

  function isValidNotes(notes) {
    if (!Array.isArray(notes) || !notes.length) return false;

    for (var i = 0; i < notes.length; i++) {
      var note = notes[i];
      if (!note ||
          typeof note.id !== 'string' ||
          !Number.isFinite(note.time) ||
          note.time < 0 ||
          note.time > TRACK_END_MS ||
          !Number.isInteger(note.lane) ||
          note.lane < 0 ||
          note.lane > 3) {
        return false;
      }
    }
    return true;
  }

  function isValidPatternRecord(record) {
    return !!record &&
      typeof record.id === 'string' &&
      typeof record.parentId === 'string' &&
      Number.isInteger(record.generation) &&
      record.generation >= 1 &&
      isValidNotes(record.notes);
  }

  function loadPatternLibrary() {
    try {
      var raw = localStorage.getItem(PATTERNS_STORAGE_KEY);
      if (!raw) return [];
      var data = JSON.parse(raw);
      if (!Array.isArray(data)) return [];
      return data.filter(isValidPatternRecord);
    } catch (err) {
      return [];
    }
  }

  function savePatternLibrary(list) {
    try {
      localStorage.setItem(PATTERNS_STORAGE_KEY, JSON.stringify(list));
    } catch (err) {
      /* 저장 불가 환경은 현재 세션 값만 사용 */
    }
  }

  function loadActivePatternId() {
    try {
      return localStorage.getItem(ACTIVE_PATTERN_KEY);
    } catch (err) {
      return null;
    }
  }

  function saveActivePatternId(id) {
    try {
      if (id) localStorage.setItem(ACTIVE_PATTERN_KEY, id);
      else localStorage.removeItem(ACTIVE_PATTERN_KEY);
    } catch (err) {
      /* ignore */
    }
  }

  function saveLastPlay(record) {
    try {
      localStorage.setItem(LAST_PLAY_STORAGE_KEY, JSON.stringify(record));
    } catch (err) {
      /* ignore */
    }
  }

  function loadMode() {
    try {
      return localStorage.getItem(MODE_STORAGE_KEY) === 'custom' ? 'custom' : 'original';
    } catch (err) {
      return 'original';
    }
  }

  function saveMode(value) {
    try {
      localStorage.setItem(MODE_STORAGE_KEY, value);
    } catch (err) {
      /* ignore */
    }
  }

  function getPatternById(id) {
    if (!id) return null;
    for (var i = 0; i < library.length; i++) {
      if (library[i].id === id) return library[i];
    }
    return null;
  }

  function getActivePattern() {
    return getPatternById(activePatternId);
  }

  function getLineageText(record) {
    if (!record) return '';

    var chain = [];
    var cursor = record;
    var guard = 0;

    while (cursor && guard < 12) {
      chain.push('G' + cursor.generation);
      if (cursor.parentId === 'original') break;
      cursor = getPatternById(cursor.parentId);
      guard++;
    }

    chain.push('Original');
    return chain.reverse().join(' → ');
  }

  function makePatternId() {
    patternCounter += 1;
    return 'p' + Date.now().toString(36) + '-' + patternCounter;
  }

  /**
   * 플레이 기록으로 새 커스텀 패턴을 만든다.
   * - 레인과 노트 구성은 부모 패턴을 그대로 유지
   * - 매칭된 입력은 actualTime으로 노트 시각만 이동
   * - 입력이 없는 miss 노트는 부모의 targetTime을 유지
   */
  function buildPatternFromPlay(parentNotes, samples, parentId, parentGeneration) {
    var notes = Cal.buildPatternNotes(parentNotes, samples, { endTime: TRACK_END_MS });

    return {
      id: makePatternId(),
      parentId: parentId,
      generation: parentGeneration + 1,
      createdAt: Date.now(),
      plays: 0,
      notes: notes
    };
  }

  function trimPatternLibrary() {
    while (library.length > MAX_PATTERNS) {
      var removeIndex = -1;
      for (var i = library.length - 1; i >= 0; i--) {
        if (library[i].id !== activePatternId) {
          removeIndex = i;
          break;
        }
      }
      if (removeIndex === -1) break;
      library.splice(removeIndex, 1);
    }
  }

  function addPatternToLibrary(record) {
    library.unshift(record);
    trimPatternLibrary();
    savePatternLibrary(library);
  }

  function recordPlay(pattern) {
    if (!pattern) return;
    pattern.plays = (pattern.plays || 0) + 1;
    savePatternLibrary(library);
  }

  var ORIGINAL_CHART = buildOriginalChart();
  library = loadPatternLibrary();
  mode = loadMode();
  activePatternId = loadActivePatternId();

  var initialActivePattern = getPatternById(activePatternId);
  if (!initialActivePattern && library.length) {
    activePatternId = library[0].id;
    initialActivePattern = library[0];
  }
  if (mode === 'custom' && !initialActivePattern) {
    mode = 'original';
  }

  saveMode(mode);
  saveActivePatternId(initialActivePattern ? activePatternId : null);

  var chart = mode === 'custom' && initialActivePattern
    ? initialActivePattern.notes
    : ORIGINAL_CHART;

  var els;
  var canvas;
  var ctx;
  var width = 0;
  var height = 0;
  var dpr = 1;

  var state = 'idle'; // idle | countdown | playing | result
  var runStart = 0;
  var chartNow = -COUNTDOWN_MS;
  var collected = [];
  var judged = new Set();
  var stats = emptyStats();
  var laneFlash = [0, 0, 0, 0];
  var lastJudge = null;
  var lastAnalysis = null;
  var rawOffset = loadOffset();
  var appliedOffset = Cal.toAppliedOffset(rawOffset);
  var raf = 0;

  var audioCtx = null;
  var masterGain = null;
  var musicBus = null;
  var sfxBus = null;
  var noiseBuffer = null;
  var musicEvents = [];
  var musicCursor = 0;
  var audioStartTime = 0;
  var activeSources = new Set();
  var muted = loadMuted();

  /* ---------- helpers ---------- */

  function emptyStats() {
    return {
      score: 0, combo: 0, maxCombo: 0,
      perfect: 0, great: 0, good: 0, bad: 0, miss: 0,
      judged: 0
    };
  }

  function loadOffset() {
    try {
      var value = parseFloat(localStorage.getItem(OFFSET_STORAGE_KEY));
      return Number.isFinite(value) ? value : 0;
    } catch (err) {
      return 0;
    }
  }

  function saveOffset(value) {
    try {
      localStorage.setItem(OFFSET_STORAGE_KEY, String(value));
    } catch (err) {
      /* file:// 등 저장이 막힌 환경에서는 현재 세션 값만 사용한다. */
    }
  }

  function signed(value, digits) {
    if (!Number.isFinite(value)) return '—';
    var d = digits || 0;
    if (Math.abs(value) < 0.5 * Math.pow(10, -d)) value = 0;
    var text = d ? value.toFixed(d) : String(Math.round(value));
    return (value > 0 ? '+' : '') + text;
  }

  function formatInt(value) {
    return Number(value).toLocaleString('en-US');
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function accuracy() {
    return stats.judged ? (stats.score / (stats.judged * 1000)) * 100 : 100;
  }

  function roundRect(context, x, y, w, h, r) {
    var radius = Math.min(r, w / 2, h / 2);
    context.beginPath();
    context.moveTo(x + radius, y);
    context.lineTo(x + w - radius, y);
    context.quadraticCurveTo(x + w, y, x + w, y + radius);
    context.lineTo(x + w, y + h);
    context.lineTo(x, y + h);
    context.lineTo(x, y + radius);
    context.quadraticCurveTo(x, y, x + radius, y);
    context.closePath();
  }

  /* ---------- audio: Web Audio 신디사이저 ---------- */

  var CHORDS = [
    { bass: 45, pad: [57, 60, 64], arp: [69, 72, 76] }, // Am
    { bass: 41, pad: [53, 57, 60], arp: [65, 69, 72] }, // F
    { bass: 48, pad: [60, 64, 67], arp: [72, 76, 79] }, // C
    { bass: 43, pad: [55, 59, 62], arp: [67, 71, 74] }  // G
  ];

  function loadMuted() {
    try {
      return localStorage.getItem(MUTE_STORAGE_KEY) === '1';
    } catch (err) {
      return false;
    }
  }

  function saveMuted(value) {
    try {
      localStorage.setItem(MUTE_STORAGE_KEY, value ? '1' : '0');
    } catch (err) {
      /* 저장 불가 환경은 현재 세션 값만 사용 */
    }
  }

  function midiToFreq(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  function createNoiseBuffer(context) {
    var length = Math.floor(context.sampleRate * 0.8);
    var buffer = context.createBuffer(1, length, context.sampleRate);
    var data = buffer.getChannelData(0);
    for (var i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  function registerSource(source) {
    activeSources.add(source);
    source.onended = function () {
      activeSources.delete(source);
    };
  }

  function ensureAudio() {
    if (audioCtx) {
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(function () {});
      return;
    }

    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;

    try {
      audioCtx = new Ctx();

      masterGain = audioCtx.createGain();
      masterGain.gain.value = muted ? 0 : 0.6;

      var compressor = audioCtx.createDynamicsCompressor();
      compressor.threshold.value = -18;
      compressor.knee.value = 16;
      compressor.ratio.value = 5;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.25;

      musicBus = audioCtx.createGain();
      musicBus.gain.value = 0.4;
      sfxBus = audioCtx.createGain();
      sfxBus.gain.value = 0.85;

      musicBus.connect(masterGain);
      sfxBus.connect(masterGain);
      masterGain.connect(compressor);
      compressor.connect(audioCtx.destination);

      noiseBuffer = createNoiseBuffer(audioCtx);

      if (audioCtx.state === 'suspended') audioCtx.resume().catch(function () {});
    } catch (err) {
      audioCtx = null;
      masterGain = null;
      musicBus = null;
      sfxBus = null;
    }
  }

  function stopActiveSources() {
    activeSources.forEach(function (source) {
      try {
        source.stop();
      } catch (err) {
        /* 이미 종료된 소스 */
      }
    });
    activeSources.clear();
  }

  function startMusic() {
    if (!audioCtx) return;
    stopActiveSources();
    musicEvents = buildMusicEvents();
    musicCursor = 0;
    audioStartTime = audioCtx.currentTime + COUNTDOWN_MS / 1000;
  }

  function scheduleMusic() {
    if (!audioCtx || !musicEvents.length) return;

    var now = audioCtx.currentTime;
    var horizon = now + MUSIC_LOOKAHEAD_SEC;

    while (musicCursor < musicEvents.length) {
      var event = musicEvents[musicCursor];
      var when = audioStartTime + event.time / 1000;
      if (when > horizon) break;

      if (when >= now - 0.05) {
        playMusicEvent(event, Math.max(when, now + 0.005));
      }
      musicCursor++;
    }
  }

  function playKick(when, velocity) {
    var osc = audioCtx.createOscillator();
    var gain = audioCtx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(150, when);
    osc.frequency.exponentialRampToValueAtTime(45, when + 0.12);

    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(0.9 * velocity, when + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.3);

    osc.connect(gain);
    gain.connect(musicBus);
    registerSource(osc);
    osc.start(when);
    osc.stop(when + 0.32);
  }

  function playSnare(when, velocity) {
    var noise = audioCtx.createBufferSource();
    noise.buffer = noiseBuffer;

    var highpass = audioCtx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 1400;

    var gain = audioCtx.createGain();
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(0.55 * velocity, when + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.19);

    noise.connect(highpass);
    highpass.connect(gain);
    gain.connect(musicBus);
    registerSource(noise);
    noise.start(when);
    noise.stop(when + 0.22);

    var body = audioCtx.createOscillator();
    var bodyGain = audioCtx.createGain();
    body.type = 'triangle';
    body.frequency.setValueAtTime(190, when);
    body.frequency.exponentialRampToValueAtTime(120, when + 0.08);
    bodyGain.gain.setValueAtTime(0.0001, when);
    bodyGain.gain.exponentialRampToValueAtTime(0.18 * velocity, when + 0.004);
    bodyGain.gain.exponentialRampToValueAtTime(0.0001, when + 0.12);

    body.connect(bodyGain);
    bodyGain.connect(musicBus);
    registerSource(body);
    body.start(when);
    body.stop(when + 0.14);
  }

  function playHat(when, velocity, open) {
    var noise = audioCtx.createBufferSource();
    noise.buffer = noiseBuffer;

    var highpass = audioCtx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 7000;

    var decay = open ? 0.16 : 0.045;
    var gain = audioCtx.createGain();
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(0.16 * velocity, when + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + decay);

    noise.connect(highpass);
    highpass.connect(gain);
    gain.connect(musicBus);
    registerSource(noise);
    noise.start(when);
    noise.stop(when + decay + 0.02);
  }

  function playBass(when, midi, duration, velocity) {
    var osc = audioCtx.createOscillator();
    var filter = audioCtx.createBiquadFilter();
    var gain = audioCtx.createGain();

    osc.type = 'triangle';
    osc.frequency.value = midiToFreq(midi);

    filter.type = 'lowpass';
    filter.frequency.value = 500;
    filter.Q.value = 0.7;

    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(0.38 * velocity, when + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + duration);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(musicBus);
    registerSource(osc);
    osc.start(when);
    osc.stop(when + duration + 0.02);
  }

  function playPad(when, midis, duration, velocity) {
    midis.forEach(function (midi, index) {
      var osc = audioCtx.createOscillator();
      var osc2 = audioCtx.createOscillator();
      var filter = audioCtx.createBiquadFilter();
      var gain = audioCtx.createGain();

      osc.type = 'sawtooth';
      osc2.type = 'sawtooth';
      osc.frequency.value = midiToFreq(midi);
      osc2.frequency.value = midiToFreq(midi);
      osc.detune.value = -7;
      osc2.detune.value = 7;

      filter.type = 'lowpass';
      filter.frequency.value = 1100 + index * 160;
      filter.Q.value = 0.6;

      gain.gain.setValueAtTime(0.0001, when);
      gain.gain.linearRampToValueAtTime(0.055 * velocity, when + 0.25);
      gain.gain.setValueAtTime(0.055 * velocity, when + Math.max(0.3, duration - 0.3));
      gain.gain.exponentialRampToValueAtTime(0.0001, when + duration);

      osc.connect(filter);
      osc2.connect(filter);
      filter.connect(gain);

      if (typeof audioCtx.createStereoPanner === 'function') {
        var panner = audioCtx.createStereoPanner();
        panner.pan.value = (index - 1) * 0.3;
        gain.connect(panner);
        panner.connect(musicBus);
      } else {
        gain.connect(musicBus);
      }

      registerSource(osc);
      registerSource(osc2);
      osc.start(when);
      osc.stop(when + duration + 0.02);
      osc2.start(when);
      osc2.stop(when + duration + 0.02);
    });
  }

  function playPiano(when, midi, velocity, destination, panValue) {
    var freq = midiToFreq(midi);
    var osc1 = audioCtx.createOscillator();
    var osc2 = audioCtx.createOscillator();
    var osc3 = audioCtx.createOscillator();
    var harmonic2 = audioCtx.createGain();
    var harmonic3 = audioCtx.createGain();
    var filter = audioCtx.createBiquadFilter();
    var gain = audioCtx.createGain();

    osc1.type = 'triangle';
    osc2.type = 'sine';
    osc3.type = 'sine';
    osc1.frequency.value = freq;
    osc2.frequency.value = freq * 2;
    osc3.frequency.value = freq * 3;

    harmonic2.gain.value = 0.25;
    harmonic3.gain.value = 0.07;

    filter.type = 'lowpass';
    filter.frequency.value = 3800;

    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(0.5 * velocity, when + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.18 * velocity, when + 0.18);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.9);

    osc1.connect(filter);
    osc2.connect(harmonic2);
    harmonic2.connect(filter);
    osc3.connect(harmonic3);
    harmonic3.connect(filter);
    filter.connect(gain);

    if (typeof panValue === 'number' && typeof audioCtx.createStereoPanner === 'function') {
      var panner = audioCtx.createStereoPanner();
      panner.pan.value = panValue;
      gain.connect(panner);
      panner.connect(destination);
    } else {
      gain.connect(destination);
    }

    registerSource(osc1);
    registerSource(osc2);
    registerSource(osc3);
    osc1.start(when);
    osc1.stop(when + 0.95);
    osc2.start(when);
    osc2.stop(when + 0.95);
    osc3.start(when);
    osc3.stop(when + 0.95);
  }

  function playCrash(when, velocity) {
    var noise = audioCtx.createBufferSource();
    noise.buffer = noiseBuffer;

    var highpass = audioCtx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 5000;

    var gain = audioCtx.createGain();
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(0.22 * velocity, when + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.9);

    noise.connect(highpass);
    highpass.connect(gain);
    gain.connect(musicBus);
    registerSource(noise);
    noise.start(when);
    noise.stop(when + 0.95);
  }

  function buildMusicEvents() {
    var events = [];
    var bars = 11;

    for (var bar = 0; bar < bars; bar++) {
      var barTime = bar * BAR_MS;
      var chordIndex = bar === 0 ? 0 : (bar - 1) % CHORDS.length;
      if (bar === bars - 1) chordIndex = 0; // 마지막은 Am으로 정리
      var chord = CHORDS[chordIndex];
      var isIntro = bar === 0;
      var isLast = bar === bars - 1;

      if (bar === 1) {
        events.push({ type: 'crash', time: barTime, velocity: 0.8 });
      }
      if (isLast) {
        events.push({ type: 'crash', time: barTime, velocity: 0.55 });
      }

      events.push({
        type: 'pad',
        time: barTime,
        midis: chord.pad,
        duration: isLast ? 2.8 : 1.9,
        velocity: isIntro ? 0.65 : 0.9
      });

      for (var beat = 0; beat < 4; beat++) {
        if (!isIntro || beat % 2 === 0) {
          events.push({
            type: 'kick',
            time: barTime + beat * 500,
            velocity: isIntro ? 0.65 : 0.9
          });
        }
      }

      if (isIntro) {
        events.push({ type: 'snare', time: barTime + 1500, velocity: 0.45 });
        events.push({ type: 'snare', time: barTime + 1750, velocity: 0.7 });
      } else {
        events.push({ type: 'snare', time: barTime + 500, velocity: 0.8 });
        events.push({ type: 'snare', time: barTime + 1500, velocity: 0.8 });
      }

      for (var step = 0; step < 8; step++) {
        events.push({
          type: 'hat',
          time: barTime + step * 250,
          velocity: step % 2 === 0 ? 0.55 : 0.35,
          open: step === 7 && !isIntro
        });
      }

      if (isIntro) {
        events.push({ type: 'bass', time: barTime, midi: chord.bass, duration: 0.9, velocity: 0.6 });
        events.push({ type: 'bass', time: barTime + 1000, midi: chord.bass, duration: 0.8, velocity: 0.6 });
      } else {
        var bassPattern = [0, 0, 7, 0];
        for (var b = 0; b < 4; b++) {
          events.push({
            type: 'bass',
            time: barTime + b * 500,
            midi: chord.bass + bassPattern[b],
            duration: 0.42,
            velocity: 0.85
          });
        }

        var arpPattern = [0, 1, 2, 1, 0, 2, 1, 2];
        for (var a = 0; a < 8; a++) {
          events.push({
            type: 'piano',
            time: barTime + a * 250,
            midi: chord.arp[arpPattern[a]],
            velocity: a % 2 === 0 ? 0.18 : 0.12,
            pan: -0.25
          });
        }
      }
    }

    events.sort(function (a, b) { return a.time - b.time; });
    return events;
  }

  function playMusicEvent(event, when) {
    if (!audioCtx) return;

    switch (event.type) {
      case 'kick':
        playKick(when, event.velocity);
        break;
      case 'snare':
        playSnare(when, event.velocity);
        break;
      case 'hat':
        playHat(when, event.velocity, event.open);
        break;
      case 'bass':
        playBass(when, event.midi, event.duration, event.velocity);
        break;
      case 'pad':
        playPad(when, event.midis, event.duration, event.velocity);
        break;
      case 'piano':
        playPiano(when, event.midi, event.velocity, musicBus, event.pan);
        break;
      case 'crash':
        playCrash(when, event.velocity);
        break;
    }
  }

  function playKeySound(lane, velocity) {
    if (!audioCtx || muted) return;
    var pan = (lane - 1.5) / 1.5 * 0.45;
    playPiano(audioCtx.currentTime + 0.005, LANE_PITCHES[lane], velocity, sfxBus, pan);
  }

  function updateMuteButton() {
    els.btnMute.textContent = muted ? '소리 OFF' : '소리 ON';
    els.btnMute.setAttribute('aria-pressed', muted ? 'false' : 'true');
  }

  function toggleMute() {
    muted = !muted;
    saveMuted(muted);

    if (audioCtx && masterGain) {
      var now = audioCtx.currentTime;
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setValueAtTime(masterGain.gain.value, now);
      masterGain.gain.linearRampToValueAtTime(muted ? 0 : 0.6, now + 0.05);
    }
    updateMuteButton();
  }

  /* ---------- HUD ---------- */

  function updateHud() {
    var acc = accuracy().toFixed(1) + '%';
    els.hudScore.textContent = formatInt(stats.score);
    els.hudCombo.textContent = String(stats.combo);
    els.hudAccuracy.textContent = acc;
    els.accValue.textContent = acc;
    els.countPerfect.textContent = String(stats.perfect);
    els.countGreat.textContent = String(stats.great);
    els.countGood.textContent = String(stats.good);
    els.countBad.textContent = String(stats.bad);
    els.countMiss.textContent = String(stats.miss);
  }

  function updateOffsetHud() {
    els.hudOffset.textContent = signed(appliedOffset) + ' ms';
  }

  function setOffsetControls(enabled) {
    els.offsetInput.disabled = !enabled;
    els.btnApplyOffset.disabled = !enabled;
  }

  /* ---------- layout ---------- */

  function getMetrics() {
    var laneW = Math.min(LANE_WIDTH_MAX, (width - 28) / 4);
    var laneW4 = laneW * 4;
    var laneX = (width - laneW4) / 2;
    var hitY = height - Math.max(74, Math.round(height * 0.16));
    var topY = 14;
    return {
      laneW: laneW,
      laneW4: laneW4,
      laneX: laneX,
      hitY: hitY,
      topY: topY,
      travel: hitY - topY
    };
  }

  function resizeCanvas() {
    if (!canvas || !canvas.parentElement) return;
    var rect = canvas.parentElement.getBoundingClientRect();
    width = Math.max(320, Math.round(rect.width));
    height = Math.max(360, Math.round(rect.height));
    dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawStage(performance.now());
  }

  /* ---------- game flow ---------- */

  function resetRun() {
    state = 'idle';
    collected = [];
    judged = new Set();
    stats = emptyStats();
    laneFlash = [0, 0, 0, 0];
    lastJudge = null;
    lastAnalysis = null;
    lastVariation = null;
    chartNow = -COUNTDOWN_MS;
    runStart = 0;

    stopActiveSources();
    musicCursor = musicEvents.length;

    els.overlay.hidden = true;
    els.btnStart.disabled = false;
    els.btnRestart.disabled = true;
    els.progressLabel.textContent = 'READY';
    setOffsetControls(true);
    els.accOverlay.classList.add('is-hidden');
    updateHud();
    updateOffsetHud();
    renderAnalysis(null);
  }

  function setMode(nextMode) {
    if (nextMode === 'original') {
      mode = 'original';
      chart = ORIGINAL_CHART;
      saveMode(mode);
      resetRun();
      updateModeUI();
      showIdleOverlay();
      drawStage(performance.now());
      return;
    }

    if (nextMode !== 'custom') return;

    if (!library.length) {
      mode = 'original';
      chart = ORIGINAL_CHART;
      saveMode(mode);
      resetRun();
      updateModeUI();
      showEmptyCustomOverlay();
      drawStage(performance.now());
      return;
    }

    var active = getActivePattern() || library[0];
    mode = 'custom';
    activePatternId = active.id;
    chart = active.notes;
    saveMode(mode);
    saveActivePatternId(activePatternId);
    resetRun();
    updateModeUI();
    showIdleOverlay();
    drawStage(performance.now());
  }

  function selectPattern(id) {
    var record = getPatternById(id);
    if (!record) return;

    mode = 'custom';
    activePatternId = record.id;
    chart = record.notes;
    saveMode(mode);
    saveActivePatternId(activePatternId);
    resetRun();
    updateModeUI();
    showIdleOverlay();
    drawStage(performance.now());
  }

  function startVariation(record) {
    if (!record) return;

    mode = 'custom';
    activePatternId = record.id;
    chart = record.notes;
    saveMode(mode);
    saveActivePatternId(activePatternId);
    resetRun();
    updateModeUI();
    startGame();
  }

  function updateModeUI() {
    var tabs = document.querySelectorAll('.mode-tab');
    for (var i = 0; i < tabs.length; i++) {
      var tabActive = tabs[i].getAttribute('data-mode') === mode;
      tabs[i].classList.toggle('is-active', tabActive);
      tabs[i].setAttribute('aria-pressed', tabActive ? 'true' : 'false');
    }

    var activePattern = getActivePattern();

    if (els.patternTabs) {
      var showTabs = mode === 'custom' && library.length > 0;
      els.patternTabs.hidden = !showTabs;

      if (showTabs) {
        els.patternTabs.innerHTML = library.map(function (record) {
          var chipActive = record.id === activePatternId ? ' is-active' : '';
          var lineage = getLineageText(record);
          return '<button class="pattern-chip' + chipActive + '" data-pattern-id="' +
            escapeHtml(record.id) + '" title="' + escapeHtml(lineage) + ' · ' +
            record.notes.length + ' notes">G' + record.generation + ' · ' +
            record.notes.length + 'n</button>';
        }).join('');
      }
    }

    if (els.modeInfo) {
      if (mode === 'original') {
        els.modeInfo.textContent = 'ORIGINAL · 고정 패턴 ' + ORIGINAL_CHART.length +
          ' notes · 저장된 커스텀 ' + library.length + '개';
        els.modeInfo.title = '오리지널 트랙은 고정입니다. 플레이 후 입력 타이밍으로 커스텀 패턴이 저장됩니다.';
      } else if (activePattern) {
        els.modeInfo.textContent = 'G' + activePattern.generation + ' · ' +
          activePattern.notes.length + ' notes · ' + getLineageText(activePattern);
        els.modeInfo.title = '계보: ' + getLineageText(activePattern);
      } else {
        els.modeInfo.textContent = '커스텀 패턴 없음';
        els.modeInfo.title = '';
      }
    }
  }

  function startGame() {
    resetRun();

    state = 'countdown';
    runStart = performance.now() + COUNTDOWN_MS;
    chartNow = -COUNTDOWN_MS;

    els.overlay.hidden = true;
    els.btnStart.disabled = true;
    els.btnRestart.disabled = false;
    els.progressLabel.textContent = 'READY';
    setOffsetControls(false);
    els.accOverlay.classList.remove('is-hidden');
    updateHud();
    updateOffsetHud();

    ensureAudio();
    startMusic();
    drawStage(performance.now());
  }

  function finish() {
    state = 'result';
    updateMisses(chartNow);

    lastAnalysis = Cal.calibrate(
      { notes: chart, inputs: collected },
      { windowMs: HIT_WINDOW_MS, minSampleCount: MIN_SAMPLE_COUNT }
    );

    var playedPattern = mode === 'custom' ? getActivePattern() : null;
    saveLastPlay({
      referenceLabel: playedPattern ? 'CUSTOM G' + playedPattern.generation : 'ORIGINAL',
      referenceId: playedPattern ? playedPattern.id : 'original',
      notes: chart,
      inputs: collected,
      createdAt: Date.now()
    });

    lastVariation = null;

    // 플레이 기록이 있으면 그 기록을 새 커스텀 패턴으로 저장한다.
    if (lastAnalysis.sampleCount > 0) {
      var parent = mode === 'custom' ? getActivePattern() : null;
      var parentId = parent ? parent.id : 'original';
      var parentGeneration = parent ? parent.generation : 0;

      if (parent) recordPlay(parent);

      lastVariation = buildPatternFromPlay(
        chart,
        lastAnalysis.samples,
        parentId,
        parentGeneration
      );
      addPatternToLibrary(lastVariation);
      updateModeUI();
    }

    renderAnalysis(lastAnalysis);
    showResultOverlay(lastAnalysis);
    els.btnStart.disabled = false;
    els.btnRestart.disabled = false;
    els.progressLabel.textContent = 'FINISHED';
    setOffsetControls(true);
    els.accOverlay.classList.add('is-hidden');
  }

  function updateMisses(now) {
    for (var i = 0; i < chart.length; i++) {
      var note = chart[i];
      if (judged.has(note.id)) continue;
      if (now <= note.time + appliedOffset + HIT_WINDOW_MS) continue;

      judged.add(note.id);
      stats.miss++;
      stats.judged++;
      stats.combo = 0;
      lastJudge = { text: 'MISS', color: '#ff6b6b', at: performance.now(), combo: 0 };
      updateHud();
    }
  }

  function findHitNote(lane, at) {
    var best = null;
    var bestAbs = Infinity;

    for (var i = 0; i < chart.length; i++) {
      var note = chart[i];
      if (note.lane !== lane || judged.has(note.id)) continue;

      var residual = at - (note.time + appliedOffset);
      var abs = Math.abs(residual);
      if (abs <= HIT_WINDOW_MS && abs < bestAbs) {
        best = note;
        bestAbs = abs;
      }
    }
    return best;
  }

  function onLane(lane, at) {
    if (state !== 'playing') return;

    laneFlash[lane] = performance.now();
    // 입력은 원본 그대로 수집한다. 매칭/배제는 분석 단계에서 다시 수행한다.
    collected.push({ time: at, lane: lane });

    var note = findHitNote(lane, at);
    if (!note) {
      playKeySound(lane, 0.22); // ghost tap도 약하게 키 사운드
      return;
    }

    judged.add(note.id);

    var residual = at - (note.time + appliedOffset);
    var abs = Math.abs(residual);
    var kind = abs <= PERFECT_MS ? 'perfect'
      : abs <= GREAT_MS ? 'great'
        : abs <= GOOD_MS ? 'good'
          : 'bad';

    var labels = { perfect: 'PERFECT', great: 'GREAT', good: 'GOOD', bad: 'BAD' };
    var colors = { perfect: '#43c98a', great: '#5aa9ff', good: '#f0b429', bad: '#f2a15c' };
    var keyVelocities = { perfect: 0.95, great: 0.78, good: 0.6, bad: 0.45 };

    playKeySound(lane, keyVelocities[kind]);

    stats[kind]++;
    stats.judged++;
    stats.score += SCORE[kind];
    stats.combo++;
    if (stats.combo > stats.maxCombo) stats.maxCombo = stats.combo;

    lastJudge = {
      text: labels[kind],
      color: colors[kind],
      at: performance.now(),
      combo: stats.combo
    };
    updateHud();
  }

  /* ---------- offset ---------- */

  function applyOffsetInput() {
    var value = Number(els.offsetInput.value);
    if (!Number.isFinite(value)) {
      els.offsetInput.value = String(rawOffset);
      return;
    }

    rawOffset = value;
    appliedOffset = Cal.toAppliedOffset(rawOffset);
    saveOffset(rawOffset);
    els.offsetInput.value = String(rawOffset);
    updateOffsetHud();

    if (state === 'idle') showIdleOverlay();
  }

  function applyAnalysisOffset(analysis) {
    rawOffset = analysis.offset;
    appliedOffset = Cal.toAppliedOffset(rawOffset);
    saveOffset(rawOffset);
    els.offsetInput.value = String(rawOffset);
    updateOffsetHud();

    var appliedText = '적용됨 ' + signed(appliedOffset) + ' ms';
    var overlayButtons = document.querySelectorAll('[data-action="apply"]');
    for (var i = 0; i < overlayButtons.length; i++) {
      overlayButtons[i].disabled = true;
      overlayButtons[i].textContent = appliedText;
    }
    var sideButton = $('btnUseOffset');
    if (sideButton) {
      sideButton.disabled = true;
      sideButton.textContent = appliedText;
    }
  }

  /* ---------- analysis panel ---------- */

  function analysisRow(label, value) {
    return '<div class="analysis-row"><span>' + label + '</span>' +
      '<span class="v">' + value + '</span></div>';
  }

  function renderAnalysis(analysis) {
    if (!analysis) {
      els.analysis.className = 'analysis-empty';
      els.analysis.textContent = '아직 플레이 기록이 없습니다.';
      els.analysisHint.textContent = '플레이 후 표시';
      return;
    }

    var canApply = analysis.reliable && analysis.sampleCount > 0;
    els.analysis.className = '';
    els.analysisHint.textContent = analysis.reliable ? '신뢰 가능' : '샘플 부족';

    els.analysis.innerHTML =
      '<div class="analysis-rows">' +
        analysisRow('offset (median)', signed(analysis.offset, 1) + ' ms') +
        analysisRow('적용 offset', signed(analysis.appliedOffset) + ' ms') +
        analysisRow('유효 샘플', analysis.sampleCount) +
        analysisRow('배제 입력', analysis.rejectedCount) +
        analysisRow('spread (MAD)', signed(analysis.spread, 1) + ' ms') +
        analysisRow('잔여 오차 중앙값', signed(analysis.residualMedian, 1) + ' ms') +
      '</div>' +
      '<div class="analysis-log mono">' + escapeHtml(analysis.diagnostics.log) + '</div>' +
      '<button id="btnUseOffset" class="btn small" ' + (canApply ? '' : 'disabled') + '>' +
        (canApply ? '이 offset 적용 (' + signed(analysis.offset, 1) + ' ms)' : 'offset 적용 불가 (샘플 부족)') +
      '</button>';
  }

  /* ---------- overlays ---------- */

  function showIdleOverlay() {
    var activePattern = getActivePattern();
    var isCustom = mode === 'custom' && activePattern;
    var kicker;
    var title;
    var desc;
    var noteInfo;

    if (isCustom) {
      kicker = 'CUSTOM · G' + activePattern.generation;
      title = '커스텀 패턴 G' + activePattern.generation;
      desc = '플레이 기록으로 저장된 패턴입니다. 레인은 그대로이고, 각 노트의 입력 지점만 반영됩니다.';
      noteInfo = activePattern.notes.length + ' notes · ' + getLineageText(activePattern);
    } else {
      kicker = 'ORIGINAL TRACK · 4 LANE';
      title = '오리지널 트랙';
      desc = '고정된 오리지널 패턴입니다. 플레이를 마치면 입력한 키 타이밍으로 새 커스텀 패턴이 저장됩니다.';
      noteInfo = ORIGINAL_CHART.length + ' notes · 저장된 커스텀 ' + library.length + '개';
    }

    els.accOverlay.classList.add('is-hidden');
    els.overlay.hidden = false;
    els.overlay.innerHTML =
      '<div class="overlay-card">' +
        '<div class="overlay-kicker">' + kicker + '</div>' +
        '<div class="overlay-title">' + title + '</div>' +
        '<p class="overlay-desc">' + desc + '</p>' +
        '<div class="overlay-actions">' +
          '<button class="btn primary" data-action="start">시작</button>' +
        '</div>' +
        '<p class="overlay-sub">적용 offset <strong>' + signed(appliedOffset) + ' ms</strong> · ' + noteInfo + ' · BPM 120</p>' +
      '</div>';
  }

  function showEmptyCustomOverlay() {
    els.accOverlay.classList.add('is-hidden');
    els.overlay.hidden = false;
    els.overlay.innerHTML =
      '<div class="overlay-card">' +
        '<div class="overlay-kicker">CUSTOM · EMPTY</div>' +
        '<div class="overlay-title">커스텀 패턴이 없습니다</div>' +
        '<p class="overlay-desc">오리지널 트랙을 한 번 플레이하면 입력한 키 타이밍으로 첫 커스텀 패턴이 자동 저장됩니다. 레인 구성은 그대로 유지됩니다.</p>' +
        '<div class="overlay-actions">' +
          '<button class="btn primary" data-action="start">오리지널 트랙 시작</button>' +
        '</div>' +
        '<p class="overlay-sub">저장된 커스텀 0개 · 플레이 후 자동 생성</p>' +
      '</div>';
  }

  function judgeTag(kind, label, count) {
    return '<span class="tag ' + kind + '">' + label + ' ' + count + '</span>';
  }

  function showResultOverlay(analysis) {
    var canApply = analysis.reliable && analysis.sampleCount > 0;
    var activePattern = getActivePattern();
    var modeLabel = mode === 'custom' && activePattern
      ? 'CUSTOM · G' + activePattern.generation
      : 'ORIGINAL TRACK';

    var savedHtml = lastVariation
      ? '<div>새 커스텀 저장: <strong>G' + lastVariation.generation + ' · ' +
        lastVariation.notes.length + ' notes</strong></div>' +
        '<div>레인은 유지되고 입력 타이밍만 반영되었습니다.</div>'
      : '<div>유효 입력이 없어 새 패턴을 저장하지 않았습니다.</div>';

    els.overlay.hidden = false;
    els.overlay.innerHTML =
      '<div class="overlay-card">' +
        '<div class="overlay-kicker">RESULT · ' + modeLabel + '</div>' +
        '<div class="overlay-score">' + formatInt(stats.score) + '</div>' +
        '<div class="overlay-acc">ACC ' + accuracy().toFixed(1) + '% · MAX COMBO ' + stats.maxCombo + '</div>' +
        '<div class="overlay-judges">' +
          judgeTag('perfect', 'PERFECT', stats.perfect) +
          judgeTag('great', 'GREAT', stats.great) +
          judgeTag('good', 'GOOD', stats.good) +
          judgeTag('bad', 'BAD', stats.bad) +
          judgeTag('miss', 'MISS', stats.miss) +
        '</div>' +
        '<div class="overlay-analysis">' +
          '<div>median rawError <strong>' + signed(analysis.offset, 1) + ' ms</strong></div>' +
          savedHtml +
          '<div>' + (canApply
            ? '유효 샘플 ' + analysis.sampleCount + '개 · offset 적용 가능'
            : '샘플 부족 (' + analysis.sampleCount + '/' + MIN_SAMPLE_COUNT + ') · 적용 비권장') +
          '</div>' +
        '</div>' +
        '<div class="overlay-actions">' +
          (lastVariation
            ? '<button class="btn primary" data-action="play-variation">새 변형 시작</button>' +
              '<button class="btn" data-action="restart">다시 시작</button>'
            : '<button class="btn primary" data-action="restart">다시 시작</button>') +
          (canApply ? '<button class="btn" data-action="apply">offset 적용</button>' : '') +
          '<a class="btn" href="index.html">콘솔로</a>' +
        '</div>' +
      '</div>';
  }

  /* ---------- drawing ---------- */

  function drawStage(now) {
    if (!ctx) return;

    var m = getMetrics();
    var laneRight = m.laneX + m.laneW4;

    ctx.clearRect(0, 0, width, height);

    var bg = ctx.createLinearGradient(0, 0, 0, height);
    bg.addColorStop(0, '#0a0f16');
    bg.addColorStop(0.65, '#0c121a');
    bg.addColorStop(1, '#0e1620');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    var glow = ctx.createRadialGradient(width / 2, m.hitY, 10, width / 2, m.hitY, m.laneW4 * 0.75);
    glow.addColorStop(0, 'rgba(90, 169, 255, 0.07)');
    glow.addColorStop(1, 'rgba(90, 169, 255, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);

    for (var i = 0; i < 4; i++) {
      var laneX = m.laneX + i * m.laneW;
      if (i % 2 === 0) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.014)';
        ctx.fillRect(laneX, 0, m.laneW, height);
      }
    }

    ctx.strokeStyle = 'rgba(143, 161, 182, 0.12)';
    ctx.lineWidth = 1;
    for (var b = 0; b <= 4; b++) {
      var boundaryX = m.laneX + b * m.laneW;
      ctx.beginPath();
      ctx.moveTo(boundaryX, 0);
      ctx.lineTo(boundaryX, height);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(m.laneX, 0, m.laneW4, height);
    ctx.clip();

    // 비트 그리드
    var beatMs = 500;
    var firstBeat = Math.floor((chartNow - 1200) / beatMs) * beatMs;
    for (var t = firstBeat; t <= chartNow + APPROACH_MS; t += beatMs) {
      var beatProgress = (chartNow - (t + appliedOffset - APPROACH_MS)) / APPROACH_MS;
      if (beatProgress < 0 || beatProgress > 1) continue;

      var beatY = m.topY + beatProgress * m.travel;
      ctx.strokeStyle = Math.round(t / beatMs) % 4 === 0
        ? 'rgba(143, 161, 182, 0.16)'
        : 'rgba(143, 161, 182, 0.055)';
      ctx.beginPath();
      ctx.moveTo(m.laneX, beatY);
      ctx.lineTo(laneRight, beatY);
      ctx.stroke();
    }

    // 노트
    for (var n = 0; n < chart.length; n++) {
      var note = chart[n];
      if (judged.has(note.id)) continue;

      var noteProgress = (chartNow - (note.time + appliedOffset - APPROACH_MS)) / APPROACH_MS;
      if (noteProgress < 0 || noteProgress > 1) continue;

      var noteY = m.topY + noteProgress * m.travel;
      var noteX = m.laneX + note.lane * m.laneW + 9;
      var noteW = m.laneW - 18;
      var noteH = 15;

      ctx.shadowColor = NOTE_GLOW;
      ctx.shadowBlur = 12;
      ctx.fillStyle = NOTE_COLOR;
      roundRect(ctx, noteX, noteY - noteH / 2, noteW, noteH, 7);
      ctx.fill();
      ctx.shadowBlur = 0;
    }

    ctx.restore();

    // 판정선
    var lineGradient = ctx.createLinearGradient(m.laneX, 0, laneRight, 0);
    lineGradient.addColorStop(0, 'rgba(90, 169, 255, 0.15)');
    lineGradient.addColorStop(0.5, 'rgba(232, 238, 246, 0.55)');
    lineGradient.addColorStop(1, 'rgba(242, 161, 92, 0.15)');
    ctx.fillStyle = lineGradient;
    ctx.fillRect(m.laneX, m.hitY - 1, m.laneW4, 2);

    // 리셉터
    for (var r = 0; r < 4; r++) {
      var receptorX = m.laneX + r * m.laneW;
      var flash = Math.max(0, 1 - (now - laneFlash[r]) / 180);
      var laneColor = LANES[r];

      if (flash > 0) {
        ctx.globalAlpha = flash * 0.35;
        ctx.fillStyle = laneColor.color;
        ctx.beginPath();
        ctx.arc(receptorX + m.laneW / 2, m.hitY, m.laneW * 0.55, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      ctx.fillStyle = 'rgba(8, 12, 18, 0.78)';
      roundRect(ctx, receptorX + 10, m.hitY - 18, m.laneW - 20, 36, 9);
      ctx.fill();

      ctx.strokeStyle = flash > 0 ? laneColor.color : 'rgba(143, 161, 182, 0.25)';
      ctx.lineWidth = 1.5;
      roundRect(ctx, receptorX + 10, m.hitY - 18, m.laneW - 20, 36, 9);
      ctx.stroke();

      ctx.fillStyle = flash > 0 ? laneColor.color : 'rgba(232, 238, 246, 0.45)';
      ctx.font = '700 13px ' + MONO;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(laneColor.key, receptorX + m.laneW / 2, m.hitY + 1);
    }

    // 진행 바
    if (state === 'playing' || state === 'result') {
      var progress = Math.max(0, Math.min(1, chartNow / TRACK_END_MS));
      ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
      ctx.fillRect(m.laneX, 6, m.laneW4, 3);
      ctx.fillStyle = '#5aa9ff';
      ctx.fillRect(m.laneX, 6, m.laneW4 * progress, 3);
    }

    // 판정 텍스트
    if (lastJudge) {
      var age = now - lastJudge.at;
      if (age < 700) {
        var alpha = 1 - age / 700;
        ctx.globalAlpha = alpha;
        ctx.fillStyle = lastJudge.color;
        ctx.font = '800 26px ' + FONT;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(lastJudge.text, width / 2, m.hitY - 110 - age * 0.02);

        if (lastJudge.combo > 1) {
          ctx.font = '600 12px ' + MONO;
          ctx.fillStyle = 'rgba(232, 238, 246, 0.75)';
          ctx.fillText(lastJudge.combo + ' COMBO', width / 2, m.hitY - 86 - age * 0.02);
        }
        ctx.globalAlpha = 1;
      } else {
        lastJudge = null;
      }
    }
  }

  function drawCountdown(now) {
    if (!ctx) return;

    var remain = runStart - now;
    var step = Math.max(1, Math.min(3, Math.ceil(remain / (COUNTDOWN_MS / 3))));

    ctx.fillStyle = 'rgba(4, 8, 13, 0.55)';
    ctx.fillRect(0, 0, width, height);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#e8eef6';
    ctx.font = '800 ' + Math.min(90, Math.round(height * 0.17)) + 'px ' + FONT;
    ctx.fillText(String(step), width / 2, height / 2 - 8);

    ctx.fillStyle = '#8fa1b6';
    ctx.font = '600 12px ' + MONO;
    ctx.fillText('READY · ' + signed(appliedOffset) + 'ms OFFSET', width / 2, height / 2 + 54);
  }

  /* ---------- loop ---------- */

  function loop() {
    raf = requestAnimationFrame(loop);
    var now = performance.now();

    scheduleMusic();

    if (state === 'countdown') {
      chartNow = now - runStart;
      drawStage(now);
      if (chartNow >= 0) {
        state = 'playing';
        els.progressLabel.textContent = 'PLAYING';
      } else {
        drawCountdown(now);
      }
      return;
    }

    if (state === 'playing') {
      chartNow = now - runStart;
      updateMisses(chartNow);
      drawStage(now);

      if (chartNow > TRACK_END_MS + appliedOffset + HIT_WINDOW_MS + END_PAD_MS) {
        finish();
      }
      return;
    }

    drawStage(now);
  }

  /* ---------- events ---------- */

  function onKeyDown(event) {
    if (event.repeat) return;

    if (event.code === 'Space' || event.code === 'Enter') {
      if (state === 'idle' || state === 'result') {
        event.preventDefault();
        startGame();
      }
      return;
    }

    var lane = CODE_TO_LANE[event.code];
    if (lane === undefined) return;
    event.preventDefault();

    if (state === 'playing') {
      onLane(lane, performance.now() - runStart);
    }
  }

  function onPointerDown(event) {
    if (state !== 'playing') return;

    var rect = canvas.getBoundingClientRect();
    var x = event.clientX - rect.left;
    var m = getMetrics();
    if (x < m.laneX || x >= m.laneX + m.laneW4) return;

    var lane = Math.max(0, Math.min(3, Math.floor((x - m.laneX) / m.laneW)));
    onLane(lane, performance.now() - runStart);
  }

  function bind() {
    els.btnStart.addEventListener('click', startGame);
    els.btnRestart.addEventListener('click', startGame);
    els.btnApplyOffset.addEventListener('click', applyOffsetInput);
    els.offsetInput.addEventListener('change', applyOffsetInput);
    els.btnMute.addEventListener('click', toggleMute);

    if (els.patternTabs) {
      els.patternTabs.addEventListener('click', function (event) {
        var chip = event.target.closest('[data-pattern-id]');
        if (chip) selectPattern(chip.getAttribute('data-pattern-id'));
      });
    }

    var modeTabs = document.querySelectorAll('.mode-tab');
    for (var i = 0; i < modeTabs.length; i++) {
      modeTabs[i].addEventListener('click', function (event) {
        setMode(event.currentTarget.getAttribute('data-mode'));
      });
    }

    els.overlay.addEventListener('click', function (event) {
      var actionEl = event.target.closest('[data-action]');
      if (!actionEl) return;

      var action = actionEl.getAttribute('data-action');
      if (action === 'start' || action === 'restart') {
        startGame();
      } else if (action === 'apply' && lastAnalysis) {
        applyAnalysisOffset(lastAnalysis);
      } else if (action === 'play-variation' && lastVariation) {
        startVariation(lastVariation);
      }
    });

    els.analysis.addEventListener('click', function (event) {
      if (event.target.closest('#btnUseOffset') && lastAnalysis) {
        applyAnalysisOffset(lastAnalysis);
      }
    });

    window.addEventListener('keydown', onKeyDown);
    canvas.addEventListener('pointerdown', onPointerDown);

    var rafResize = 0;
    window.addEventListener('resize', function () {
      cancelAnimationFrame(rafResize);
      rafResize = requestAnimationFrame(resizeCanvas);
    });

    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(function () {
        cancelAnimationFrame(rafResize);
        rafResize = requestAnimationFrame(resizeCanvas);
      }).observe(canvas.parentElement);
    }
  }

  function init() {
    els = {
      hudScore: $('hudScore'),
      hudCombo: $('hudCombo'),
      hudAccuracy: $('hudAccuracy'),
      hudOffset: $('hudOffset'),
      btnStart: $('btnStart'),
      btnRestart: $('btnRestart'),
      btnMute: $('btnMute'),
      modeInfo: $('modeInfo'),
      patternTabs: $('patternTabs'),
      overlay: $('overlay'),
      progressLabel: $('progressLabel'),
      offsetInput: $('offsetInput'),
      btnApplyOffset: $('btnApplyOffset'),
      analysis: $('analysis'),
      analysisHint: $('analysisHint'),
      accOverlay: $('accOverlay'),
      accValue: $('accValue'),
      countPerfect: $('countPerfect'),
      countGreat: $('countGreat'),
      countGood: $('countGood'),
      countBad: $('countBad'),
      countMiss: $('countMiss')
    };

    canvas = $('stage');
    ctx = canvas.getContext('2d');

    els.offsetInput.value = String(rawOffset);
    updateHud();
    updateOffsetHud();
    updateMuteButton();
    updateModeUI();
    renderAnalysis(null);
    showIdleOverlay();
    bind();
    resizeCanvas();
    requestAnimationFrame(loop);
  }

  init();
})();
