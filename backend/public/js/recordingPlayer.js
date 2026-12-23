(function () {
  // Plays one class recording (Resources → Class recordings).
  //
  // Own controls instead of the browser's, because those offer "download", picture-in-picture
  // and a fullscreen that shows the bare video: here the whole stage goes fullscreen, so the
  // student's name and ID stay on top. Removing them pauses the video and is reported.
  // The server decides who may watch and hands out the play id (services/recordingPlayService.js).
  window.AceIIIT = window.AceIIIT || {};

  var MOVE_MS = 7000;
  var CHECK_MS = 1500;
  var MAX_RETRIES = 3;
  var MAX_TAMPERS = 3;
  var SPEEDS = [1, 1.25, 1.5, 1.75, 2];
  var ICON = {
    play: '<path d="M8 5v14l11-7z" fill="currentColor"/>',
    pause: '<path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"/>',
    sound: '<path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor"/><path d="M16 8.5a5 5 0 0 1 0 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    muted: '<path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor"/><path d="M16 9.5l5 5M21 9.5l-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'
  };
  var current = null;

  function guard() {
    return window.AceIIIT.contentGuard;
  }

  function store() {
    return window.AceIIIT.__store || window.AceIIIT.store;
  }

  function icon(name) {
    return '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">' + ICON[name] + '</svg>';
  }

  function clock(seconds) {
    var s = Math.max(0, Math.floor(seconds || 0));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var pad = function (n) { return (n < 10 ? "0" : "") + n; };
    return (h ? h + ":" + pad(m) : m) + ":" + pad(s % 60);
  }

  function el(p, name) {
    return p.root.querySelector('[data-rp="' + name + '"]');
  }

  // ---- Watermark on the video ----
  function drawMark(p) {
    if (p.mark && p.mark.parentNode) p.mark.parentNode.removeChild(p.mark);
    var lines = guard().watermarkLines(p.ctx);
    var mark = document.createElement("div");
    mark.className = "rp-mark";
    mark.setAttribute("aria-hidden", "true");
    var tile = document.createElement("div");
    tile.className = "rp-mark-tile";
    tile.style.backgroundImage = guard().watermarkTile(p.ctx);
    var tag = document.createElement("div");
    tag.className = "rp-mark-tag";
    lines.forEach(function (line) {
      var row = document.createElement("span");
      row.textContent = line;
      tag.appendChild(row);
    });
    mark.appendChild(tile);
    mark.appendChild(tag);
    p.mark = mark;
    p.markText = tag.textContent;
    moveMark(p);
    p.stage.appendChild(mark);
  }

  function moveMark(p) {
    var tag = p.mark && p.mark.lastChild;
    if (!tag) return;
    tag.style.left = Math.round(3 + Math.random() * 47) + "%";
    tag.style.top = Math.round(5 + Math.random() * 68) + "%";
  }

  function shown(node, minOpacity) {
    var style = window.getComputedStyle(node);
    var box = node.getBoundingClientRect();
    return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) >= minOpacity && box.width > 20 && box.height > 8;
  }

  function markIntact(p) {
    var mark = p.mark;
    if (!mark || mark.parentNode !== p.stage || mark.childNodes.length !== 2) return false;
    var tag = mark.lastChild;
    return shown(mark, 0.95) && shown(mark.firstChild, 0.1) && shown(tag, 0.3) && tag.textContent === p.markText &&
      window.getComputedStyle(mark.firstChild).backgroundImage !== "none";
  }

  function checkMark(p) {
    if (current !== p || p.stopped || !p.mark || !p.root.isConnected || !p.stage.getClientRects().length) return;
    if (markIntact(p)) return;
    p.tampers += 1;
    p.video.pause();
    guard().report("watermark_tamper", "class recording");
    if (p.tampers >= MAX_TAMPERS) {
      fail(p, "Playback stopped because the name on the video was removed.", "Reload", function () { window.location.reload(); });
      return;
    }
    drawMark(p);
  }

  // ---- Messages over the stage ----
  function say(p, text) {
    var box = el(p, "status");
    if (box) box.textContent = text || "";
  }

  /** A video taken off the page keeps its sound and downloads until it's told to stop. */
  function dropVideo(p) {
    var video = p.video;
    p.stopped = true;
    p.mark = null;
    p.video = null;
    if (!video) return;
    video.pause();
    video.removeAttribute("src");
    video.load();
  }

  function fail(p, text, actionLabel, action) {
    dropVideo(p);
    var stage = el(p, "stage");
    stage.innerHTML = '<div class="rp-message" role="alert"><p></p>' + (action ? '<button type="button" class="button button-primary"></button>' : '') + '</div>';
    stage.querySelector("p").textContent = text;
    if (action) {
      var button = stage.querySelector("button");
      button.textContent = actionLabel;
      button.addEventListener("click", action);
    }
  }

  // ---- Playback ----
  function start(p, at, autoplay) {
    dropVideo(p);
    var stage = el(p, "stage");
    stage.innerHTML = '<div class="rp-message" aria-busy="true"><p>Loading the recording…</p></div>';
    Promise.all([store().startRecording(p.id), guard().context()]).then(function (got) {
      if (current !== p) return;
      p.info = got[0];
      p.ctx = got[1] || {};
      p.root.querySelector(".rp-title").textContent = p.info.name.replace(/\.(mp4|webm|ogv|ogg|m4v)$/i, "");
      if (p.onInfo) p.onInfo(p.info);
      build(p, at, autoplay);
    }).catch(function (error) {
      if (current !== p) return;
      fail(p, (error && error.message) || "The recording couldn't be opened.", "Try again", function () { start(p, at, true); });
    });
  }

  function build(p, at, autoplay) {
    var stage = el(p, "stage");
    p.stage = stage;
    stage.innerHTML =
      '<video class="rp-video" playsinline preload="metadata" disablepictureinpicture disableremoteplayback controlslist="nodownload nofullscreen noremoteplayback"></video>' +
      '<div class="rp-status" data-rp="status" role="status"></div>' +
      '<div class="rp-controls">' +
      '<button type="button" class="rp-btn" data-rp="play" aria-label="Play">' + icon("play") + '</button>' +
      '<button type="button" class="rp-btn rp-skip" data-rp="back" aria-label="Back 10 seconds">-10</button>' +
      '<button type="button" class="rp-btn rp-skip" data-rp="ahead" aria-label="Forward 10 seconds">+10</button>' +
      '<input type="range" class="rp-seek" data-rp="seek" min="0" max="0" step="1" value="0" aria-label="Position">' +
      '<span class="rp-time" data-rp="time">0:00</span>' +
      '<select class="rp-speed" data-rp="speed" aria-label="Speed">' + SPEEDS.map(function (s) { return '<option value="' + s + '">' + s + '×</option>'; }).join("") + '</select>' +
      '<button type="button" class="rp-btn" data-rp="mute" aria-label="Mute">' + icon("sound") + '</button>' +
      '<button type="button" class="rp-btn" data-rp="full" aria-label="Fullscreen">' + icon("full") + '</button>' +
      '</div>';
    var video = stage.querySelector("video");
    p.video = video;
    p.stopped = false;
    p.seeking = false;
    if (p.ctx.watermark) drawMark(p);

    var seek = el(p, "seek");
    var showTime = function () {
      var t = p.seeking ? Number(seek.value) : video.currentTime;
      if (!p.seeking) seek.value = String(Math.floor(t));
      el(p, "time").textContent = clock(t) + " / " + clock(video.duration);
      seek.setAttribute("aria-valuetext", clock(t) + " of " + clock(video.duration));
    };
    var showPlay = function () {
      el(p, "play").innerHTML = icon(video.paused ? "play" : "pause");
      el(p, "play").setAttribute("aria-label", video.paused ? "Play" : "Pause");
      stage.classList.toggle("is-playing", !video.paused);
    };
    var on = function (name, fn) { video.addEventListener(name, function (event) { if (current === p && p.video === video && !p.stopped) fn(event); }); };
    on("loadedmetadata", function () {
      seek.max = String(Math.floor(video.duration || 0));
      if (at) video.currentTime = at;
      video.playbackRate = p.speed;
      el(p, "speed").value = String(p.speed);
      showTime();
      if (autoplay) play(p);
    });
    on("timeupdate", function () { p.lastTime = video.currentTime; showTime(); });
    on("play", showPlay);
    on("pause", showPlay);
    on("waiting", function () { say(p, "Loading…"); });
    on("playing", function () { say(p, ""); p.retries = 0; });
    on("seeked", function () { say(p, ""); });
    on("error", function () { recover(p); });
    on("enterpictureinpicture", function () { if (document.exitPictureInPicture) document.exitPictureInPicture().catch(function () {}); });
    // iPhones can only make the bare video fullscreen: leave that and fill the screen ourselves.
    on("webkitbeginfullscreen", function () { if (video.webkitExitFullscreen) video.webkitExitFullscreen(); stage.classList.add("is-filled"); });

    video.addEventListener("click", function () { toggle(p); });
    el(p, "play").addEventListener("click", function () { toggle(p); });
    el(p, "back").addEventListener("click", function () { jump(p, -10); });
    el(p, "ahead").addEventListener("click", function () { jump(p, 10); });
    el(p, "mute").addEventListener("click", function () {
      video.muted = !video.muted;
      this.innerHTML = icon(video.muted ? "muted" : "sound");
      this.setAttribute("aria-label", video.muted ? "Unmute" : "Mute");
    });
    el(p, "speed").addEventListener("change", function () { p.speed = Number(this.value) || 1; video.playbackRate = p.speed; });
    el(p, "full").addEventListener("click", function () { fullscreen(p); });
    seek.addEventListener("input", function () { p.seeking = true; showTime(); });
    seek.addEventListener("change", function () { p.seeking = false; video.currentTime = Number(seek.value); showTime(); });
    video.src = p.info.url;
  }

  function play(p) {
    var started = p.video.play();
    if (started && started.catch) started.catch(function () {}); // blocked autoplay: the button is there
  }

  function toggle(p) {
    if (!p.video || p.stopped) return;
    if (p.video.paused) play(p);
    else p.video.pause();
  }

  function jump(p, seconds) {
    if (!p.video || p.stopped || !p.video.duration) return;
    p.video.currentTime = Math.max(0, Math.min(p.video.duration - 1, p.video.currentTime + seconds));
  }

  function fullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }

  function fullscreen(p) {
    var stage = p.stage;
    if (stage.classList.contains("is-filled")) return stage.classList.remove("is-filled");
    if (fullscreenElement()) return (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    var request = stage.requestFullscreen || stage.webkitRequestFullscreen;
    if (!request) return stage.classList.add("is-filled");
    var asked = request.call(stage);
    if (asked && asked.catch) asked.catch(function () { stage.classList.add("is-filled"); });
  }

  /** The video stopped loading: ask the server why, then resume, take over, or explain. */
  function recover(p) {
    var at = p.lastTime || 0;
    store().checkRecording(p.id, p.info.play).then(function () {
      if (current !== p) return;
      if (!navigator.onLine || p.retries >= MAX_RETRIES) {
        fail(p, "The recording stopped loading. Check your connection and try again in a minute.", "Try again", function () { p.retries = 0; start(p, at, true); });
        return;
      }
      p.retries += 1;
      say(p, "Reconnecting…");
      window.setTimeout(function () { if (current === p) start(p, at, true); }, 2000 * p.retries);
    }).catch(function (error) {
      if (current !== p) return;
      var code = error && error.code;
      if (code === "PLAY_EXPIRED" || code === "PLAY_REQUIRED") return start(p, at, true);
      if (code === "PLAY_REPLACED") return fail(p, "This account started a recording on another device or tab, so it stopped here.", "Play here instead", function () { start(p, at, true); });
      fail(p, (error && error.message) || "The recording stopped loading.", "Try again", function () { start(p, at, true); });
    });
  }

  function onKey(event) {
    var p = current;
    if (!p || !p.video || p.stopped || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target.closest && event.target.closest("input, select, textarea, button, a")) return;
    var key = event.key;
    if (key === " " || key === "k") toggle(p);
    else if (key === "ArrowLeft") jump(p, -10);
    else if (key === "ArrowRight") jump(p, 10);
    else if (key === "f") fullscreen(p);
    else if (key === "Escape" && p.stage.classList.contains("is-filled")) p.stage.classList.remove("is-filled");
    else return;
    event.preventDefault();
  }

  function onFullscreen() {
    var p = current;
    // Someone made the bare video fullscreen: that would hide the name, so leave it.
    if (p && p.video && fullscreenElement() === p.video) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  }

  /** opts: { id, backHref, onInfo(info) } */
  function mount(root, opts) {
    unmount();
    var p = { root: root, id: opts.id, onInfo: opts.onInfo, retries: 0, tampers: 0, speed: 1, lastTime: 0, video: null, mark: null, timers: [] };
    current = p;
    root.innerHTML =
      '<section class="rp" aria-label="Class recording">' +
      '<a class="rp-back" href="' + opts.backHref + '">‹ All recordings</a>' +
      '<h2 class="rp-title"></h2>' +
      '<div class="rp-stage" data-rp="stage"></div>' +
      '<p class="rp-note">Your name and ID are on this recording. Sharing it breaks the AceIIIT terms and can close your access.</p>' +
      '</section>';
    p.timers.push(window.setInterval(function () { moveMark(p); }, MOVE_MS));
    p.timers.push(window.setInterval(function () {
      if (!root.isConnected) unmount();
      else checkMark(p);
    }, CHECK_MS));
    document.addEventListener("keydown", onKey);
    document.addEventListener("fullscreenchange", onFullscreen);
    document.addEventListener("webkitfullscreenchange", onFullscreen);
    start(p, 0, false);
  }

  function unmount() {
    var p = current;
    if (!p) return;
    current = null;
    p.timers.forEach(function (t) { window.clearInterval(t); });
    document.removeEventListener("keydown", onKey);
    document.removeEventListener("fullscreenchange", onFullscreen);
    document.removeEventListener("webkitfullscreenchange", onFullscreen);
    dropVideo(p);
  }

  window.AceIIIT.recordingPlayer = {
    mount: mount,
    unmount: unmount,
    /** True while this recording is on screen, so a page refresh can leave it alone. */
    isShowing: function (id) { return Boolean(current && current.id === id && current.root.isConnected); }
  };
})();
