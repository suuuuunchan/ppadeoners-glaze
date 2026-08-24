/* =========================================================
   빠더너스 괴담 — 스크롤 스텝 인터랙션
   ---------------------------------------------------------
   · 375×812 프레임을 화면에 맞춰 스케일한 고정 무대 위에
     시퀀스(.step) 11개가 겹쳐 있다.
   · 문서 스크롤은 .track 의 .page 들이 만든다. 스텝 하나 = data-span 장.
   · 스크롤 위치로 스텝 크로스페이드와 내부 진행률(--q)을 계산한다.
       - 스텝이 반쯤 드러나면 [data-reveal="load"/"ripple"] 1회 재생
       - 완전히 사라지면 되돌려 다시 찾아와도 재생된다
       - [data-reveal="scroll"] 은 --q 구간(data-q-from/to)에 물려 되감긴다
   ========================================================= */
(function () {
  'use strict';

  var DW = 375, DH = 812;
  var FADE = 0.5;  // 스텝 크로스페이드 구간 (장 높이 배수) — 각 스텝 마지막 장의 후반부

  var stage = document.getElementById('stage');
  var track = document.getElementById('track');
  var stepEls = stage.querySelectorAll('.step');

  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduceMotion) document.documentElement.classList.remove('js');

  var vh = window.innerHeight;
  var scale = 1;
  var steps = [];
  var pages = [];

  /* ---------------------------------------------------------
     수학
     --------------------------------------------------------- */
  function clamp01(t) { return t < 0 ? 0 : t > 1 ? 1 : t; }
  function smooth(t) { t = clamp01(t); return t * t * (3 - 2 * t); }
  var EASE = {
    outCubic: function (t) { return 1 - Math.pow(1 - t, 3); },
    inOutCubic: function (t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  };

  /* ---------------------------------------------------------
     스텝 등록 + 트랙(페이지) 생성
     --------------------------------------------------------- */
  for (var i = 0; i < stepEls.length; i++) {
    var el = stepEls[i];
    var scrolls = [];
    var scrollEls = el.querySelectorAll('[data-reveal="scroll"]');
    for (var j = 0; j < scrollEls.length; j++) {
      var from = parseFloat(scrollEls[j].getAttribute('data-q-from'));
      var to = parseFloat(scrollEls[j].getAttribute('data-q-to'));
      scrolls.push({
        el: scrollEls[j],
        from: isNaN(from) ? 0 : from,
        to: isNaN(to) ? 1 : to
      });
    }
    var tall = parseFloat(el.getAttribute('data-tall')) || 0;   // 812 보다 긴 프레임 높이
    var hold = parseFloat(el.getAttribute('data-hold')) || 0;   // 긴 프레임이 제자리에 멈춰 있는 구간 (프레임 px)
    var step = {
      el: el,
      index: i,
      tall: tall,
      hold: hold,
      pages: [],
      sy: 0,
      hp: 0,
      // 긴 스텝도 장을 더 붙일 수 있다 — 첫 장이 긴 프레임(--sy), 나머지는 후속 연출(--q)
      span: Math.max(1, parseInt(el.getAttribute('data-span'), 10) || 1),
      tallEnd: 0,
      // 활성화 즉시 재생: 체인 뒤(data-reveal-after)도, 장 게이트(data-at)도 없는 것
      loads: el.querySelectorAll('[data-reveal="load"]:not([data-reveal-after]):not([data-at]):not([data-sy-at]):not([data-hold-at]), [data-reveal="ripple"]:not([data-reveal-after]):not([data-at]):not([data-sy-at]):not([data-hold-at])'),
      // 조건부 재생: 장 도달(data-at) · 홀드 진행(data-hold-at) · 프레임 스크롤(data-sy-at)
      //             또는 앞 요소 완료(data-reveal-after) 를 기다리는 것
      gated: el.querySelectorAll('[data-reveal][data-at], [data-reveal][data-sy-at], [data-reveal][data-hold-at], [data-reveal][data-reveal-after]'),
      reveals: el.querySelectorAll('[data-reveal]'),
      videos: el.querySelectorAll('video'),
      scrolls: scrolls,
      start: 0,
      end: 0,
      ql: 0,
      shown: false,
      visible: null
    };
    el._step = step;
    steps.push(step);
  }

  (function buildTrack() {
    for (var s = 0; s < steps.length; s++) {
      for (var p = 0; p < steps[s].span; p++) {
        var page = document.createElement('div');
        page.className = 'page';
        track.appendChild(page);
        pages.push(page);
        steps[s].pages.push(page);
      }
    }
  })();

  /* ---------------------------------------------------------
     레이아웃 — 무대 스케일 + 페이지 높이 + 스텝 구간
     --------------------------------------------------------- */
  /* 뷰포트 측정 — 100lvh(주소창이 접힌 큰 뷰포트) 프로브.
     모바일에서 주소창이 오르내려도 이 값은 변하지 않아, 스크롤 중 재배치로
     화면이 점프하는 일이 없다. (100lvh 미지원 브라우저는 100vh 로 동작) */
  var vpProbe = document.createElement('div');
  vpProbe.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:100vh;visibility:hidden;pointer-events:none;';
  try { if (window.CSS && CSS.supports('height', '100lvh')) vpProbe.style.height = '100lvh'; } catch (e) {}
  document.body.appendChild(vpProbe);

  var lastVW = 0, lastVH = 0;

  function layout() {
    var vw = document.documentElement.clientWidth || window.innerWidth;
    var vhL = vpProbe.offsetHeight || window.innerHeight;
    // 숨겨진 탭/접힌 패널에서 뷰포트가 0 으로 잡히면 scale(0) 으로 굳는다 — 다음 프레임에 다시 시도
    if (!vw || !vhL) { requestAnimationFrame(function () { layout(); update(); }); return; }
    // 주소창 개폐 등 실제 치수가 그대로인 resize 는 무시 — 스크롤 위치·장 높이가 흔들리지 않는다
    if (vw === lastVW && vhL === lastVH) return;
    lastVW = vw; lastVH = vhL;
    vh = vhL;

    // 세로 크롭이 9% 이하면 가로를 꽉 채운다(cover) — 요즘 폰 비율(≈375:812)에서는 사실상 풀블리드.
    // 크롭이 그보다 크면(구형 16:9, 데스크톱 등) contain 으로 물러나 안전하게 담는다.
    var contain = Math.min(vw / DW, vhL / DH);
    var cover = vw / DW;
    scale = (DH * cover - vhL <= DH * cover * 0.09) ? cover : contain;
    var ox = Math.max(0, (vw - DW * scale) / 2);
    var oy = Math.max(0, (vhL - DH * scale) / 2);   // cover 크롭 시엔 상단 고정 — 앱바가 잘리지 않는다
    stage.style.transform = 'translate(' + ox.toFixed(2) + 'px, ' + oy.toFixed(2) + 'px) scale(' + scale + ')';

    var y = 0;
    for (var s = 0; s < steps.length; s++) {
      var st = steps[s];
      st.start = y;
      for (var p = 0; p < st.pages.length; p++) {
        // 긴 스텝의 첫 장: 화면 높이 + 홀드 구간 + 프레임 초과분 (모두 화면 px).
        // 홀드 구간에서는 프레임이 제자리에 서 있고 --hp 만 0→1 로 흐른다.
        // 나머지 장은 한 화면 — 긴 프레임을 다 내린 뒤의 후속 연출(--q) 구간이다.
        var pageH = (st.tall && p === 0) ? vh + (st.hold + st.tall - DH) * scale : vh;
        st.pages[p].style.height = pageH + 'px';
        y += pageH;
        if (st.tall && p === 0) st.tallEnd = y;
      }
      if (!st.tall) st.tallEnd = st.start;
      st.end = y;
    }
  }

  /* ---------------------------------------------------------
     리빌
     --------------------------------------------------------- */
  function chainFrom(el) {
    var id = el.getAttribute('data-reveal-id');
    if (!id) return;
    var next = document.querySelectorAll('[data-reveal-after="' + id + '"]');
    for (var i = 0; i < next.length; i++) show(next[i]);
  }

  /* 물결 띠 만들기 — 이미지를 가로 띠로 잘라 원본 <img> 의 object-fit:cover 결과를 배경으로 재현.
     띠를 transform 으로 밀어 수면이 일렁이는 느낌을 낸다. */
  function buildStrips(el, img) {
    var cs = getComputedStyle(el);
    var strips = Math.round(parseFloat(cs.getPropertyValue('--ripple-strips'))) || 18;
    var w = el.offsetWidth, h = el.offsetHeight;
    var fit = Math.max(w / img.naturalWidth, h / img.naturalHeight);
    var bw = img.naturalWidth * fit, bh = img.naturalHeight * fit;
    var ox = (w - bw) / 2, oy = (h - bh) / 2;

    var stripH = h / strips;
    var layer = document.createElement('div');
    layer.className = 'ripple-layer';
    var bars = [];
    for (var i = 0; i < strips; i++) {
      var bar = document.createElement('div');
      bar.className = 'ripple-strip';
      bar.style.top = (i * stripH) + 'px';
      bar.style.height = (stripH + 1) + 'px';   // 띠 사이 이음새 방지
      bar.style.backgroundImage = 'url("' + img.getAttribute('src') + '")';
      bar.style.backgroundSize = bw + 'px ' + bh + 'px';
      bar.style.backgroundPosition = ox + 'px ' + (oy - i * stripH) + 'px';
      layer.appendChild(bar);
      bars.push(bar);
    }
    img.style.visibility = 'hidden';
    el.appendChild(layer);
    return { layer: layer, bars: bars };
  }

  function setStrips(bars, amp, phase) {
    for (var i = 0; i < bars.length; i++) {
      var x = amp * Math.sin(i * 0.8 - phase);
      var y = amp * 0.16 * Math.cos(i * 0.8 - phase);
      bars[i].style.transform = 'translate3d(' + x.toFixed(2) + 'px,' + y.toFixed(2) + 'px,0)';
    }
  }

  /* 물결 등장 — 진폭을 서서히 죽인다 */
  function playRipple(el) {
    var img = el.querySelector('img');
    if (!img || !img.naturalWidth) { el.classList.add('is-visible'); el._settled = true; chainFrom(el); return; }

    var cs = getComputedStyle(el);
    var amp0 = parseFloat(cs.getPropertyValue('--ripple-amp')) || 26;
    var dur = parseFloat(cs.getPropertyValue('--ripple-dur')) || 1900;

    var built = buildStrips(el, img);
    var layer = built.layer, bars = built.bars;
    el.classList.add('is-visible');

    var finished = false;
    function teardown() {
      if (layer.parentNode) layer.parentNode.removeChild(layer);
      img.style.visibility = '';
      el.style.willChange = 'auto';
      el._rippleCancel = null;
    }
    function finish() {
      if (finished) return;
      finished = true;
      teardown();
      el._settled = true;
      chainFrom(el);
    }
    // 스텝이 되돌려질 때 연출 중이면 바로 걷어낸다 (체인은 타지 않음)
    el._rippleCancel = function () {
      if (finished) return;
      finished = true;
      teardown();
    };

    var t0 = null;
    function frame(now) {
      if (finished) return;
      if (t0 === null) t0 = now;
      var p = Math.min(1, (now - t0) / dur);
      setStrips(bars, amp0 * Math.pow(1 - p, 2), p * Math.PI * 2 * 2.2);
      if (p < 1) requestAnimationFrame(frame);
      else finish();
    }
    requestAnimationFrame(frame);
    // 백그라운드 탭 등으로 rAF 가 멈춰도 띠가 어긋난 채 굳지 않도록 시간 기준 마무리
    setTimeout(finish, dur + 600);
  }

  function play(el) {
    clearTimeout(el._hideT);
    el.classList.remove('is-hiding');
    if (reduceMotion) { el.classList.add('is-visible'); el._settled = true; chainFrom(el); return; }
    if (el.getAttribute('data-reveal') === 'ripple') { playRipple(el); return; }

    el.classList.add('is-visible');

    var settled = false;
    function settle() {
      if (settled) return;
      settled = true;
      el._settled = true;
      el.style.willChange = 'auto';
      chainFrom(el);
    }
    el.addEventListener('transitionend', function onEnd(e) {
      if (e.propertyName !== 'filter') return;
      el.removeEventListener('transitionend', onEnd);
      settle();
    });
    // transitionend 가 유실되는 경우(탭 전환 등)를 대비한 보정.
    // 단, 전환이 아직 진행 중이면 settle 하지 않는다 — 진행 중에 체인을 태우면
    // 앞 요소의 전환이 깨진다. 끝난 것이 확인될 때까지 짧게 재확인한다.
    var cs = getComputedStyle(el);
    var ms = function (v) {
      v = (v || '0s').split(',')[0].trim();
      return v.indexOf('ms') > -1 ? parseFloat(v) : parseFloat(v) * 1000;
    };
    var tries = 0;
    function fallback() {
      if (settled) return;
      var op = parseFloat(getComputedStyle(el).opacity);
      if (op >= 0.98 || document.hidden || tries++ > 20) settle();
      else setTimeout(fallback, 300);
    }
    setTimeout(fallback, ms(cs.transitionDuration) + ms(cs.transitionDelay) + 400);
  }

  /* 조건부 재생 게이트
     data-at="0.5"        : 스텝 내부 진행률(장 도달)이 그 값 이상이어야 재생
     data-reveal-after=id : 앞 요소의 연출이 완전히 끝나야 재생
     둘 다 있으면 둘 다 만족해야 한다 — 스크롤이 빨라도 순서가 뒤집히지 않는다 */
  function canShow(el) {
    var at = parseFloat(el.getAttribute('data-at'));
    if (!isNaN(at)) {
      var stepEl = el.closest('.step');
      var st = stepEl && stepEl._step;
      if (!st || !st.shown || st.ql < at) return false;
    }
    var holdAt = parseFloat(el.getAttribute('data-hold-at'));
    if (!isNaN(holdAt)) {
      var stepElH = el.closest('.step');
      var stH = stepElH && stepElH._step;
      if (!stH || !stH.shown || stH.hp < holdAt) return false;
    }
    var syAt = parseFloat(el.getAttribute('data-sy-at'));
    if (!isNaN(syAt)) {
      var stepEl2 = el.closest('.step');
      var st2 = stepEl2 && stepEl2._step;
      if (!st2 || !st2.shown || st2.sy < syAt) return false;
    }
    var after = el.getAttribute('data-reveal-after');
    if (after) {
      var pre = document.querySelector('[data-reveal-id="' + after + '"]');
      if (pre && !pre._settled) return false;
    }
    return true;
  }

  // 이미지를 품은 요소는 디코딩이 끝난 뒤 재생 — 검은 화면에서 툭 튀는 것 방지
  function show(el) {
    if (el.classList.contains('is-visible') || el._pending) return;
    if (!canShow(el)) return;
    var img = el.tagName === 'IMG' ? el : el.querySelector('img');
    if (!img || img.complete) { play(el); return; }
    el._pending = true;
    var done = false;
    function once() { if (!done) { done = true; el._pending = false; play(el); } }
    img.addEventListener('load', once);
    img.addEventListener('error', once);
    setTimeout(once, 3000);
  }

  /* ---------------------------------------------------------
     스텝 활성화 / 되돌리기
     --------------------------------------------------------- */
  /* 스텝 안의 영상 — 스텝이 숨겨져 있으면 브라우저가 자동재생을 보류하므로
     activate/reset 에 맞춰 직접 켜고 끈다 (보이지 않는 동안 디코딩도 아낀다) */
  function setVideos(step, playing) {
    for (var i = 0; i < step.videos.length; i++) {
      var v = step.videos[i];
      if (playing) {
        var p = v.play();
        if (p && p.catch) p.catch(function () {});   // 자동재생이 막히면 poster 가 그대로 남는다
      } else {
        v.pause();
        v.currentTime = 0;
      }
    }
  }

  function activate(step) {
    step.shown = true;
    step.el.classList.add('is-active');
    setVideos(step, true);
    for (var i = 0; i < step.loads.length; i++) show(step.loads[i]);
  }

  function resetEl(el) {
    if (el._rippleCancel) el._rippleCancel();
    clearTimeout(el._hideT);
    el.classList.remove('is-hiding');
    el._settled = false;
    // 되감기 트랜지션이 보이지 않도록 잠시 끄고 초기 상태로
    el.style.transition = 'none';
    el.classList.remove('is-visible');
    el.style.willChange = '';
    void el.offsetWidth;
    el.style.transition = '';
  }

  function reset(step) {
    step.shown = false;
    step.el.classList.remove('is-active');
    setVideos(step, false);
    for (var i = 0; i < step.reveals.length; i++) resetEl(step.reveals[i]);
  }

  /* 스크롤을 되돌릴 때의 되감기 — 즉시 끄지 않고 짧은 페이드로 걷어낸다.
     (등장 1s 안팎 ↔ 퇴장 0.45s: 역순이 자연스럽되 굼뜨지 않게) */
  function fadeOutEl(el) {
    if (el._rippleCancel) el._rippleCancel();
    el._settled = false;
    el._pending = false;
    el.classList.add('is-hiding');
    el.classList.remove('is-visible');
    clearTimeout(el._hideT);
    el._hideT = setTimeout(function () { el.classList.remove('is-hiding'); }, 500);
  }

  /* ---------------------------------------------------------
     스크롤 → 스텝 상태
     --------------------------------------------------------- */
  function update() {
    var y = window.pageYOffset;
    var fade = FADE * vh;
    var last = steps.length - 1;

    for (var i = 0; i < steps.length; i++) {
      var s = steps[i];

      // 크로스페이드: 이전 스텝 마지막 장의 후반부에서 나가고 / 들어온다
      var opIn = i === 0 ? 1 : smooth((y - (s.start - fade)) / fade);
      var opOut = i === last ? 1 : 1 - smooth((y - (s.end - fade)) / fade);
      var op = opIn * opOut;

      var visible = op > 0.002;
      if (visible !== s.visible) {
        s.visible = visible;
        s.el.style.visibility = visible ? 'visible' : 'hidden';
      }
      s.el.style.opacity = op.toFixed(4);

      if (op >= 0.5 && !s.shown) activate(s);
      else if (op <= 0.002 && s.shown) reset(s);

      if (!visible) continue;

      if (s.tall) {
        // 스크롤량을 프레임 px 로 환산해 앞쪽 hold 만큼은 제자리(--hp), 그 뒤부터 프레임이 올라간다(--sy)
        var raw = (y - s.start) / scale;
        s.hp = s.hold ? clamp01(raw / s.hold) : 1;
        s.sy = Math.max(0, Math.min(s.tall - DH, raw - s.hold));
        s.el.style.setProperty('--sy', s.sy.toFixed(2));
        s.el.style.setProperty('--hp', s.hp.toFixed(4));
      }

      // 내부 진행률(--q): 연출 구간의 시작 → 마지막 장 시작 (마지막 장은 나가는 구간)
      //  · 일반 스텝     : 첫 장 시작부터
      //  · 긴 스텝       : 긴 장을 다 내린 지점부터 (긴 장 안의 진행은 --sy 가 맡는다)
      var qStart = s.tall ? s.tallEnd : s.start;
      var qLen = (s.tall ? s.span - 2 : s.span - 1) * vh;
      var ql = qLen > 0 ? clamp01((y - qStart) / qLen) : 1;
      if (reduceMotion) ql = 1;
      s.ql = ql;
      s.el.style.setProperty('--q', EASE.inOutCubic(ql).toFixed(4));
      s.el.style.setProperty('--q1', EASE.inOutCubic(clamp01(ql / 0.5)).toFixed(4));
      s.el.style.setProperty('--q2', EASE.inOutCubic(clamp01((ql - 0.5) / 0.5)).toFixed(4));

      // 조건부 요소: 장에 도달했거나 앞 요소가 끝났으면 재생, 장 아래로 되돌아가면 숨김
      if (s.shown) {
        for (var g = 0; g < s.gated.length; g++) {
          var ge = s.gated[g];
          var at = parseFloat(ge.getAttribute('data-at'));
          var syAt = parseFloat(ge.getAttribute('data-sy-at'));
          var holdAt = parseFloat(ge.getAttribute('data-hold-at'));
          var on = ge.classList.contains('is-visible');
          // 문턱보다 한참 아래로 되돌아가면 페이드로 걷는다 — 문턱과 해제점 사이(히스테리시스)
          // 를 넉넉히 둬서 경계에서 스크롤이 오르내려도 깜빡이지 않는다
          if (!on) show(ge);
          else if (!isNaN(at) && at > 0 && ql < at - 0.3) fadeOutEl(ge);
          else if (!isNaN(syAt) && syAt > 0 && s.sy < syAt - 150) fadeOutEl(ge);
          else if (!isNaN(holdAt) && holdAt > 0 && s.hp < holdAt - 0.08) fadeOutEl(ge);
        }
      }

      for (var k = 0; k < s.scrolls.length; k++) {
        var sc = s.scrolls[k];
        var p = clamp01((ql - sc.from) / Math.max(0.0001, sc.to - sc.from));
        sc.el.style.setProperty('--p-op', EASE.outCubic(p).toFixed(4));
        sc.el.style.setProperty('--p-bl', EASE.inOutCubic(p).toFixed(4));
      }
    }
  }

  /* ---------------------------------------------------------
     캐러셀 (시퀀스 4)
     가운데 한 장이 서고 다음 장이 오른쪽 끝에 걸친다.
     좌우 화살표와 가로 스와이프로 넘기며, 끝에서는 순환한다.
     --------------------------------------------------------- */
  (function carousels() {
    var SLIDE_X = 80, GAP_STEP = 231;   // Figma: image 78 x=80, image 79 x=311

    var els = stage.querySelectorAll('[data-carousel]');
    for (var c = 0; c < els.length; c++) setup(els[c]);

    function setup(el) {
      var rail = el.querySelector('.carousel-rail');
      var slides = rail ? rail.querySelectorAll('.slide') : [];
      if (!slides.length) return;

      for (var i = 0; i < slides.length; i++) slides[i].style.left = (SLIDE_X + i * GAP_STEP) + 'px';
      rail.style.width = (SLIDE_X + slides.length * GAP_STEP) + 'px';

      var index = 0;
      function go(to) {
        index = (to % slides.length + slides.length) % slides.length;
        el.style.setProperty('--i', index);
        for (var i = 0; i < slides.length; i++) slides[i].classList.toggle('is-current', i === index);
      }
      go(0);

      var stepEl = el.closest('.step');
      var prev = stepEl.querySelector('[data-carousel-prev]');
      var next = stepEl.querySelector('[data-carousel-next]');
      if (prev) prev.addEventListener('click', function () { go(index - 1); });
      if (next) next.addEventListener('click', function () { go(index + 1); });

      // 스와이프 — 가로로 움직인 것이 확실할 때만 잡는다 (세로 스크롤이 스텝을 넘겨야 하므로)
      var x0 = null, y0 = null, locked = false;
      el.addEventListener('touchstart', function (e) {
        x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; locked = false;
      }, { passive: true });
      el.addEventListener('touchmove', function (e) {
        if (x0 === null) return;
        var dx = e.touches[0].clientX - x0, dy = e.touches[0].clientY - y0;
        if (!locked && Math.abs(dx) > Math.abs(dy) + 4) locked = true;
        if (locked && e.cancelable) e.preventDefault();
      }, { passive: false });
      el.addEventListener('touchend', function (e) {
        if (x0 !== null && locked) {
          var dx = e.changedTouches[0].clientX - x0;
          if (Math.abs(dx) > 40) go(index + (dx < 0 ? 1 : -1));
        }
        x0 = y0 = null; locked = false;
      });
    }
  })();

  /* ---------------------------------------------------------
     상품 상세 오버레이 (4_1)
     4번의 '자세히 보기' 로 열고, 공용 앱바의 닫기(또는 Esc)로 닫는다.
     떠 있는 동안은 문서 스크롤을 잠가 뒤 시퀀스가 넘어가지 않게 한다.
     --------------------------------------------------------- */
  (function sheet() {
    var el = document.getElementById('sheet41');
    var opener = stage.querySelector('.btn-choose');
    var closer = stage.querySelector('.appbar .close');
    if (!el || !opener) return;

    function isOpen() { return el.classList.contains('is-open'); }

    function setOpen(on) {
      el.classList.toggle('is-open', on);
      el.setAttribute('aria-hidden', on ? 'false' : 'true');
      document.body.classList.toggle('sheet-open', on);
    }

    opener.addEventListener('click', function (e) { e.preventDefault(); setOpen(true); });
    if (closer) closer.addEventListener('click', function () { if (isOpen()) setOpen(false); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && isOpen()) setOpen(false);
    });

    // iOS 사파리는 overflow:hidden 만으로 터치 스크롤이 막히지 않는다
    function block(e) { if (isOpen() && e.cancelable) e.preventDefault(); }
    window.addEventListener('touchmove', block, { passive: false });
    window.addEventListener('wheel', block, { passive: false });
  })();

  /* ---------------------------------------------------------
     초기화
     --------------------------------------------------------- */
  layout();
  update();

  var ticking = false;
  window.addEventListener('scroll', function () {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(function () { update(); ticking = false; });
  }, { passive: true });

  var resizeTimer;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () { layout(); update(); }, 100);
  });

  window.addEventListener('load', function () { layout(); update(); });
  // 백그라운드에서는 rAF 가 멈춰 스크롤 상태가 밀릴 수 있다 — 다시 보일 때 맞춰준다
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') { layout(); update(); }
  });
})();
