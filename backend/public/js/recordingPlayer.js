(function () {
  // Plays one class recording (Resources → Class recordings).
  //
  // Own controls instead of the browser's, because those offer "download", picture-in-picture
  // and a fullscreen that shows the bare video: here the whole stage goes fullscreen, so the
  // student's name and ID stay on top. Removing them pauses the video and is reported.
  // The page works the way students know from YouTube: same keys, double-tap to skip, hold for 2x,
  // controls that step aside, the folder's other classes beside the player and its notes under it,
  // and a class carries on from where it was left. The next class never starts by itself: students
  // can open a limited number a day (COURSE_VIDEOS_PER_DAY).
  // The server decides who may watch and hands out the play id (services/recordingPlayService.js).
  window.AceIIIT = window.AceIIIT || {};

  var MOVE_MS = 20000;
  var CHECK_MS = 1500;
  var MAX_RETRIES = 3;
  var MAX_TAMPERS = 3;
  var SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  var IDLE_MS = 3000; // controls step aside
  var SEEK_WAIT_MS = 220; // quick skips add up to one request
  var SPINNER_MS = 300; // shorter waits show nothing
  var WHY_MS = 3000;
  var STUCK_MS = 20000; // no picture for this long: ask the server and reconnect
  var PREPARE_MS = 20000; // a class that isn't ready yet: ask again
  var DOUBLE_TAP_MS = 300;
  var HOLD_MS = 500; // press and hold: 2x until you let go
  var HOLD_SPEED = 2;
  var RESUME_FROM = 15; // seconds
  var PLACES_KEPT = 150;
  var ICON = {
    play: '<path d="M8 5v14l11-7z" fill="currentColor"/>',
    pause: '<path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"/>',
    sound: '<path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor"/><path d="M16 8.5a5 5 0 0 1 0 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    muted: '<path d="M4 9v6h4l5 4V5L8 9z" fill="currentColor"/><path d="M16 9.5l5 5M21 9.5l-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    replay: '<path d="M12 5V1L7 6l5 5V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z" fill="currentColor"/>',
    next: '<path d="M5 5v14l10.5-7zM16.5 5H19v14h-2.5z" fill="currentColor"/>',
    back: '<path d="M12 5.4a7.8 7.8 0 1 1-7.8 7.8" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><path d="M12.6 1.6v7.6L7.8 5.4z" fill="currentColor"/><text x="12" y="16" text-anchor="middle" font-size="7.6" font-weight="800" fill="currentColor">10</text>',
    ahead: '<path d="M12 5.4a7.8 7.8 0 1 0 7.8 7.8" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><path d="M11.4 1.6v7.6l4.8-3.8z" fill="currentColor"/><text x="12" y="16" text-anchor="middle" font-size="7.6" font-weight="800" fill="currentColor">10</text>',
    small: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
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

  function esc(text) {
    return String(text === null || text === undefined ? "" : text).replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; });
  }

  function titleOf(name) {
    return String(name || "").replace(/\.(mp4|webm|ogv|ogg|m4v|mov)$/i, "");
  }

  /** "1 h 24 min" */
  function spoken(seconds) {
    var minutes = Math.max(1, Math.round(seconds / 60));
    var h = Math.floor(minutes / 60);
    return (h ? h + " h" + (minutes % 60 ? " " : "") : "") + (minutes % 60 || !h ? (minutes % 60) + " min" : "");
  }

  function clock(seconds) {
    var s = Math.max(0, Math.floor(seconds || 0));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var pad = function (n) { return (n < 10 ? "0" : "") + n; };
    return (h ? h + ":" + pad(m) : m) + ":" + pad(s % 60);
  }

  // ---- What this browser remembers: speed and volume, and the place in each class ----
  function read(key) {
    try { return JSON.parse(window.localStorage.getItem(key) || "{}") || {}; } catch (_e) { return {}; }
  }

  function write(key, value) {
    try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (_e) { /* private window or full */ }
  }

  function placesKey(userId) {
    return "aceiiit_class_places_" + (userId || "");
  }

  /** { t, d, done } for a class this student got into on this browser, or null. */
  function progress(userId, id) {
    var place = read(placesKey(userId))[id];
    return place && place.d && (place.done || place.t >= RESUME_FROM) ? place : null;
  }

  /** The class they were last in the middle of, { id, name, t, d }, or null. */
  function lastUnfinished(userId) {
    var places = read(placesKey(userId));
    var id = Object.keys(places).filter(function (key) { return places[key].name && !places[key].done && places[key].t >= RESUME_FROM; })
      .sort(function (a, b) { return places[b].at - places[a].at; })[0];
    return id ? { id: id, name: places[id].name, t: places[id].t, d: places[id].d } : null;
  }

  /** 0 to 1 */
  function watchedPart(userId, id) {
    var seen = progress(userId, id);
    return !seen ? 0 : seen.done ? 1 : Math.min(1, seen.t / seen.d);
  }

  function percent(part) {
    return Math.max(3, Math.round(part * 100)) + "%";
  }

  function seenBar(part) {
    return '<span class="rp-seen"><span style="width:' + percent(part) + '"></span></span>';
  }

  /** A class's picture with its length and how much of it was watched, for any list of classes. */
  function thumbHtml(userId, file) {
    var seen = progress(userId, file.id);
    var length = file.durationMs ? file.durationMs / 1000 : (seen && seen.d) || 0;
    var part = watchedPart(userId, file.id);
    return '<span class="rp-thumb">' + icon("play") +
      (file.hasThumbnail === false ? '' : '<img src="/api/materials/files/' + encodeURIComponent(file.id) + '/thumbnail" alt="" loading="lazy" onerror="this.remove()">') +
      (length ? '<span class="rp-len">' + clock(length) + '</span>' : '') +
      (part ? seenBar(part) : '') + '</span>';
  }

  /** "42 min left", "Watched", or the length of a class not started yet. */
  function seenText(userId, file) {
    var seen = progress(userId, file.id);
    if (seen && seen.done) return "Watched";
    if (seen) return spoken(Math.max(60, seen.d - seen.t)) + " left";
    return file.durationMs ? spoken(file.durationMs / 1000) : "";
  }

  function savePlace(p) {
    var video = p.video;
    if (!video || !video.duration || !p.started) return;
    var places = read(placesKey(p.userId));
    var t = p.target === null ? video.currentTime : p.target;
    var done = video.ended || t > video.duration - Math.min(30, video.duration * 0.05);
    places[p.id] = { t: done ? 0 : Math.floor(t), d: Math.floor(video.duration), done: done, at: Date.now(), name: p.title };
    var ids = Object.keys(places);
    if (ids.length > PLACES_KEPT) {
      ids.sort(function (a, b) { return places[a].at - places[b].at; }).slice(0, ids.length - PLACES_KEPT).forEach(function (id) { delete places[id]; });
    }
    write(placesKey(p.userId), places);
    p.savedAt = Date.now();
    showSeen(p);
  }

  /** A class that's gone from the folder shouldn't be offered under "Continue watching". */
  function forgetPlace(p) {
    var places = read(placesKey(p.userId));
    delete places[p.id];
    write(placesKey(p.userId), places);
  }

  function saveTaste(p) {
    write("aceiiit_player", { speed: p.speed, volume: p.volume, muted: p.muted });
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

  /** The page's watermark already covers the player; only real fullscreen needs the video's own tile. */
  function syncFull(p) {
    var full = fullscreenElement() === p.stage;
    p.stage.classList.toggle("is-full", full);
    return full;
  }

  function markIntact(p) {
    var mark = p.mark;
    var full = syncFull(p);
    if (!mark || mark.parentNode !== p.stage || mark.childNodes.length !== 2) return false;
    var tag = mark.lastChild;
    return shown(mark, 0.95) && shown(tag, 0.3) && tag.textContent === p.markText &&
      (!full || (shown(mark.firstChild, 0.1) && window.getComputedStyle(mark.firstChild).backgroundImage !== "none"));
  }

  /** Wants to play but nothing has moved for a while: ask why and pick up from the same place. */
  function checkStuck(p) {
    if (!p.video || p.stopped || p.video.paused || p.video.ended || document.hidden) { p.movedAt = Date.now(); return; }
    if (Date.now() - p.movedAt < STUCK_MS) return;
    p.movedAt = Date.now();
    recover(p);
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
  /** A short line at the top left, optionally with one button. */
  function say(p, text, actionLabel, action) {
    var box = el(p, "status");
    window.clearTimeout(p.sayTimer);
    if (!box) return;
    box.textContent = text || "";
    if (!text || !action) return;
    var button = document.createElement("button");
    button.type = "button";
    button.textContent = actionLabel;
    button.addEventListener("click", function () { say(p, ""); action(); });
    box.appendChild(button);
    p.sayTimer = window.setTimeout(function () { say(p, ""); }, 8000);
  }

  function busy(p, on) {
    window.clearTimeout(p.busyTimer);
    if (!on) { p.stage.classList.remove("is-busy"); return; }
    if (!p.stage.classList.contains("is-busy")) p.busyTimer = window.setTimeout(function () { p.stage.classList.add("is-busy"); }, SPINNER_MS);
  }

  /** "+20" on the side that was tapped, or the new volume or speed in the middle. */
  function flash(p, text, side) {
    var bubble = el(p, "bubble");
    if (!bubble) return;
    bubble.className = "rp-bubble" + (side ? " is-" + side : "");
    bubble.textContent = text;
    void bubble.offsetWidth; // restart the fade
    bubble.classList.add("is-shown");
  }

  /** A video taken off the page keeps its sound and downloads until it's told to stop. */
  function dropVideo(p) {
    var video = p.video;
    if (video) savePlace(p);
    p.stopped = true;
    p.mark = null;
    p.video = null;
    p.target = null;
    [p.busyTimer, p.seekTimer, p.idleTimer, p.sayTimer, p.tapTimer, p.holdTimer, p.prepareTimer].forEach(function (t) { window.clearTimeout(t); });
    if (!video) return;
    video.pause();
    video.removeAttribute("src");
    video.load();
  }

  function fail(p, text, actionLabel, action) {
    dropVideo(p);
    var stage = el(p, "stage");
    stage.classList.remove("is-playing", "is-idle", "is-busy", "is-ended");
    stage.innerHTML = '<div class="rp-message" role="alert"><p></p>' + (action ? '<button type="button" class="button button-primary"></button>' : '') + '</div>';
    stage.querySelector("p").textContent = text;
    if (action) {
      var button = stage.querySelector("button");
      button.textContent = actionLabel;
      button.addEventListener("click", action);
    }
  }

  /** What to show while (re)starting: the last picture, or else the class's thumbnail. */
  function stillOf(p) {
    var video = p.video;
    var still;
    if (video && video.videoWidth && video.readyState >= 2) {
      still = document.createElement("canvas");
      still.width = video.videoWidth;
      still.height = video.videoHeight;
      still.getContext("2d").drawImage(video, 0, 0);
    } else {
      if (p.still) return p.still;
      still = new Image();
      still.alt = "";
      still.addEventListener("error", function () { still.remove(); });
      still.src = "/api/materials/files/" + encodeURIComponent(p.id) + "/thumbnail";
    }
    still.className = "rp-still";
    still.setAttribute("aria-hidden", "true");
    return still;
  }

  function dropStill(p) {
    if (p.still) p.still.remove();
    p.still = null;
  }

  // ---- Playback ----
  /** Not ready to play yet: say so once, then keep asking and start by itself when it is. */
  function prepare(p, at, text) {
    if (text) fail(p, text);
    p.prepareTimer = window.setTimeout(function () { if (current === p) start(p, at, true, true); }, PREPARE_MS);
  }

  /**
   * `at`: seconds, or null for wherever the student stopped last time.
   * `preparing`: the "being prepared" message is up and stays until there is something else to show.
   */
  function start(p, at, autoplay, preparing) {
    p.still = stillOf(p);
    p.startAt = at || 0;
    dropVideo(p);
    var stage = el(p, "stage");
    if (!preparing) {
      stage.classList.remove("is-playing", "is-paused", "is-idle", "is-ended", "is-choosing");
      stage.classList.add("is-busy");
      stage.innerHTML = '<div class="rp-over"><div class="rp-spinner" role="status" aria-label="Loading the recording"></div></div>';
      stage.insertBefore(p.still, stage.firstChild);
    }
    Promise.all([store().startRecording(p.id), guard().context()]).then(function (got) {
      if (current !== p) return;
      p.info = got[0];
      p.ctx = got[1] || {};
      p.title = titleOf(p.info.name);
      p.duration = p.duration || (p.info.durationMs || 0) / 1000;
      showAbout(p);
      mediaKeys(p);
      build(p, at, autoplay);
      loadFolder(p);
    }).catch(function (error) {
      if (current !== p) return;
      if (error && error.code === "RECORDING_PREPARING") return prepare(p, at, preparing ? "" : error.message);
      // While waiting, a lost connection or a restarting server is no reason to give up.
      if (preparing && error && !(error.status < 500)) return prepare(p, at);
      if (error && error.code === "DRIVE_NOT_FOUND") forgetPlace(p);
      fail(p, (error && error.message) || "The recording couldn't be opened.", "Try again", function () { start(p, at, true); });
    });
  }

  function button(name, label, inner, extra) {
    return '<button type="button" class="rp-btn' + (extra || '') + '" data-rp="' + name + '" aria-label="' + label + '" title="' + label + '">' + inner + '</button>';
  }

  function build(p, at, autoplay) {
    var stage = el(p, "stage");
    p.stage = stage;
    stage.innerHTML =
      '<video class="rp-video" playsinline preload="metadata" disablepictureinpicture disableremoteplayback controlslist="nodownload nofullscreen noremoteplayback"></video>' +
      '<div class="rp-over"><div class="rp-spinner" role="status" aria-label="Loading"></div>' +
      '<div class="rp-mid">' + button("mid-back", "Back 10 seconds", icon("back"), " rp-side-skip") +
      '<button type="button" class="rp-big" data-rp="big" tabindex="-1" aria-label="Play">' + icon("play") + '</button>' +
      button("mid-ahead", "Forward 10 seconds", icon("ahead"), " rp-side-skip") + '</div>' +
      '<div class="rp-bubble" data-rp="bubble" aria-hidden="true"></div>' +
      '<div class="rp-hold" data-rp="hold" hidden>' + HOLD_SPEED + '× while you hold</div>' +
      '<div class="rp-status" data-rp="status" role="status"></div></div>' +
      '<div class="rp-end" data-rp="end" hidden></div>' +
      '<div class="rp-controls">' +
      '<div class="rp-bar" data-rp="bar"><span class="rp-track"><span class="rp-buffered"></span><span class="rp-played"></span></span>' +
      '<input type="range" class="rp-seek" data-rp="seek" min="0" max="0" step="1" value="0" aria-label="Position">' +
      '<span class="rp-tip" data-rp="tip" aria-hidden="true"></span></div>' +
      button("play", "Play (k)", icon("play")) +
      button("next", "Next class (Shift+N)", icon("next")) +
      button("back", "Back 10 seconds (j)", icon("back")) +
      button("ahead", "Forward 10 seconds (l)", icon("ahead")) +
      '<span class="rp-sound">' + button("mute", "Mute (m)", icon("sound")) +
      '<input type="range" class="rp-volume" data-rp="volume" min="0" max="100" step="5" value="100" aria-label="Volume"></span>' +
      '<span class="rp-time" data-rp="time">0:00</span>' +
      button("speed", "Speed (&lt; and &gt;)", "1×", " rp-speed") +
      button("full", "Fullscreen (f)", icon("full")) +
      '</div>' +
      '<div class="rp-speeds" data-rp="speeds" role="group" aria-label="Speed" hidden>' +
      SPEEDS.map(function (s) { return '<button type="button" data-speed="' + s + '">' + s + '×</button>'; }).join("") + '</div>';
    var video = stage.querySelector("video");
    p.video = video;
    p.stopped = false;
    p.seeking = false;
    p.target = null;
    p.movedAt = Date.now();
    if (p.still) video.insertAdjacentElement("afterend", p.still);
    video.volume = p.volume;
    video.muted = p.muted;
    showSound(p);
    showSpeed(p);
    showNext(p);
    var place = at === null ? progress(p.userId, p.id) : null;
    if (place && place.done) place = null;
    if (place) p.startAt = place.t;
    showTime(p);
    if (p.ctx.watermark) drawMark(p);
    stage.classList.add("is-paused");
    busy(p, true);

    var seek = el(p, "seek");
    var on = function (name, fn) { video.addEventListener(name, function (event) { if (current === p && p.video === video && !p.stopped) fn(event); }); };
    on("loadedmetadata", function () {
      p.duration = video.duration || 0;
      seek.max = String(Math.floor(p.duration));
      video.playbackRate = p.speed;
      if (at) seekTo(p, at);
      else if (place && place.t < video.duration - 5) {
        seekTo(p, place.t);
        say(p, "Continuing from " + clock(place.t), "Start over", function () { seekTo(p, 0); });
      }
      showTime(p);
      if (autoplay) play(p);
    });
    on("loadeddata", function () {
      if (!video.videoWidth) say(p, "Only the sound plays here: this browser can't show this video's format. Tell your instructor.");
      if (!video.seeking) { busy(p, false); if (p.target === null) dropStill(p); }
    });
    on("timeupdate", function () {
      p.lastTime = video.currentTime;
      p.movedAt = Date.now();
      if (!video.seeking) busy(p, false);
      if (Date.now() - (p.savedAt || 0) > 5000) savePlace(p);
      showTime(p);
    });
    on("progress", function () { showTime(p); });
    on("play", function () { p.started = true; p.movedAt = Date.now(); showPlay(p); active(p); });
    on("pause", function () { showPlay(p); active(p); savePlace(p); });
    on("ended", function () { showPlay(p); active(p); savePlace(p); });
    on("waiting", function () { busy(p, true); askWhy(p); });
    on("seeking", function () { p.movedAt = Date.now(); busy(p, true); });
    on("playing", function () {
      busy(p, false);
      p.retries = 0;
      if (p.target === null) dropStill(p);
      // iPhones can drop a jump made before the video first plays: make it again.
      if (p.target !== null && !p.seeking && !p.seekTimer && !video.seeking && Math.abs(video.currentTime - p.target) > 2) video.currentTime = p.target;
    });
    on("canplay", function () { if (!video.seeking) busy(p, false); });
    on("seeked", function () {
      if (!p.seekTimer) p.target = null;
      dropStill(p);
      if (video.readyState >= 3) busy(p, false);
      showPlay(p);
      showTime(p);
    });
    on("error", function () {
      // 3 is MEDIA_ERR_DECODE: the bytes arrived, but the browser can't play on from here.
      if (video.error && video.error.code === 3) p.broken += 1;
      if (p.broken > 1) return fail(p, "This browser can't jump around in this recording. It can play from the start. Tell your instructor that the file needs converting to MP4.", "Play from the start", function () { p.broken = 0; p.target = null; start(p, 0, true); });
      recover(p);
    });
    on("enterpictureinpicture", function () { if (document.exitPictureInPicture) document.exitPictureInPicture().catch(function () {}); });
    // iPhones can only make the bare video fullscreen: leave that and fill the screen ourselves.
    on("webkitbeginfullscreen", function () { if (video.webkitExitFullscreen) video.webkitExitFullscreen(); stage.classList.add("is-filled"); });

    bindTaps(p, video);
    bindHold(p, video);
    el(p, "big").addEventListener("click", function () { toggle(p); });
    el(p, "mid-back").addEventListener("click", function () { jump(p, -10); });
    el(p, "mid-ahead").addEventListener("click", function () { jump(p, 10); });
    el(p, "next").addEventListener("click", function () { goNext(p); });
    el(p, "play").addEventListener("click", function () { toggle(p); });
    el(p, "back").addEventListener("click", function () { jump(p, -10); });
    el(p, "ahead").addEventListener("click", function () { jump(p, 10); });
    el(p, "mute").addEventListener("click", function () { mute(p); });
    el(p, "volume").addEventListener("input", function () { setVolume(p, Number(this.value) / 100); });
    el(p, "speed").addEventListener("click", function () { openSpeeds(p, el(p, "speeds").hidden); });
    el(p, "speeds").addEventListener("click", function (event) {
      var choice = event.target.closest("[data-speed]");
      if (!choice) return;
      setSpeed(p, Number(choice.dataset.speed) || 1);
      openSpeeds(p, false);
    });
    el(p, "full").addEventListener("click", function () { fullscreen(p); });
    // Dragging shows the time at once. Parts already loaded follow the finger; the rest loads on release.
    seek.addEventListener("input", function () {
      p.seeking = true;
      p.target = Number(seek.value);
      if (isLoaded(p, p.target)) video.currentTime = p.target;
      tip(p, p.target);
      showTime(p);
      active(p);
    });
    seek.addEventListener("change", function () { p.seeking = false; tip(p, null); seekTo(p, Number(seek.value)); });
    el(p, "bar").addEventListener("pointermove", function (event) {
      if (event.pointerType === "touch" || p.seeking || !video.duration) return;
      var box = seek.getBoundingClientRect();
      tip(p, Math.max(0, Math.min(1, (event.clientX - box.left - 7) / (box.width - 14))) * video.duration);
    });
    el(p, "bar").addEventListener("pointerleave", function () { if (!p.seeking) tip(p, null); });
    video.src = p.info.url;
  }

  // ---- What the controls show ----
  function showTime(p) {
    var video = p.video;
    if (!video) return;
    var d = video.duration || p.duration || 0;
    var t = p.target !== null ? p.target : video.readyState ? video.currentTime : p.startAt;
    var seek = el(p, "seek");
    if (seek.max === "0") seek.max = String(Math.floor(d));
    if (!p.seeking) seek.value = String(Math.floor(t));
    el(p, "time").textContent = clock(t) + " / " + clock(d);
    seek.setAttribute("aria-valuetext", clock(t) + " of " + clock(d));
    var loaded = t;
    for (var i = 0; i < video.buffered.length; i += 1) {
      if (video.buffered.start(i) <= t + 1 && video.buffered.end(i) > loaded) loaded = video.buffered.end(i);
    }
    var bar = el(p, "bar");
    bar.style.setProperty("--played", d ? String(Math.min(1, t / d)) : "0");
    bar.style.setProperty("--loaded", d ? String(Math.min(1, loaded / d)) : "0");
  }

  function showPlay(p) {
    var video = p.video;
    var name = video.ended ? "replay" : video.paused ? "play" : "pause";
    var label = video.ended ? "Watch again" : video.paused ? "Play" : "Pause";
    el(p, "play").innerHTML = icon(name);
    el(p, "big").innerHTML = icon(name);
    el(p, "big").setAttribute("aria-label", label);
    showEnd(p);
    el(p, "play").setAttribute("aria-label", label + " (k)");
    el(p, "play").title = label + " (k)";
    p.stage.classList.toggle("is-playing", !video.paused);
    p.stage.classList.toggle("is-paused", video.paused);
  }

  function showSound(p) {
    var quiet = p.video.muted || !p.video.volume;
    el(p, "mute").innerHTML = icon(quiet ? "muted" : "sound");
    el(p, "mute").setAttribute("aria-label", quiet ? "Unmute (m)" : "Mute (m)");
    el(p, "mute").title = quiet ? "Unmute (m)" : "Mute (m)";
    el(p, "volume").value = String(quiet ? 0 : Math.round(p.video.volume * 100));
  }

  function tip(p, t) {
    var node = el(p, "tip");
    node.classList.toggle("is-shown", t !== null);
    if (t === null) return;
    node.textContent = clock(t);
    node.style.setProperty("--at", String(t / (p.video.duration || 1)));
  }

  /** Something moved: show the controls, and step aside again after a few quiet seconds. */
  function active(p) {
    window.clearTimeout(p.idleTimer);
    p.stage.classList.remove("is-idle");
    p.idleTimer = window.setTimeout(function () { hide(p); }, IDLE_MS);
  }

  function hide(p) {
    if (current !== p || !p.video || p.video.paused || p.seeking || !el(p, "speeds").hidden) return;
    p.stage.classList.add("is-idle");
  }

  /** Mouse: click plays or pauses, double-click is fullscreen. Finger: tap shows or hides the
      controls, double-tap on a side skips 10 seconds and every further tap adds 10. */
  function bindTaps(p, video) {
    var touch = false;
    var last = { at: 0, side: "" };
    video.addEventListener("pointerdown", function (event) { touch = event.pointerType === "touch"; });
    video.addEventListener("click", function (event) {
      if (!p.video || p.stopped || p.swallow) return;
      if (!touch) {
        p.stage.focus({ preventScroll: true });
        toggle(p);
        return;
      }
      var box = video.getBoundingClientRect();
      var x = (event.clientX - box.left) / box.width;
      var side = x < 0.35 ? "left" : x > 0.65 ? "right" : "";
      var again = side && side === last.side && Date.now() - last.at < DOUBLE_TAP_MS * (last.skipping ? 2.5 : 1);
      window.clearTimeout(p.tapTimer);
      if (again) jump(p, side === "left" ? -10 : 10);
      else {
        var wasIdle = p.stage.classList.contains("is-idle");
        p.tapTimer = window.setTimeout(function () {
          if (current !== p || !p.video) return;
          if (wasIdle || p.video.paused) active(p);
          else hide(p);
        }, side ? DOUBLE_TAP_MS : 0);
      }
      last = { at: Date.now(), side: side, skipping: again };
    });
    video.addEventListener("dblclick", function () { if (!touch) fullscreen(p); });
  }

  /** Press and hold plays at 2x until it's let go. A finger that starts scrolling cancels it. */
  function bindHold(p, video) {
    var holding = false;
    var stop = function () {
      window.clearTimeout(p.holdTimer);
      if (!holding) return;
      holding = false;
      p.swallow = true; // letting go isn't a click
      if (p.video !== video) return;
      video.playbackRate = p.speed;
      el(p, "hold").hidden = true;
    };
    video.addEventListener("pointerdown", function (event) {
      if (event.button || video.paused || p.speed >= HOLD_SPEED) return;
      p.holdTimer = window.setTimeout(function () {
        if (current !== p || p.video !== video || video.paused) return;
        holding = true;
        video.playbackRate = HOLD_SPEED;
        el(p, "hold").hidden = false;
        hide(p);
      }, HOLD_MS);
    });
    ["pointerup", "pointercancel", "pointerleave"].forEach(function (name) { video.addEventListener(name, stop); });
  }

  // ---- The page around the video: title, notes, the folder's other classes ----
  function showAbout(p) {
    var file = p.file;
    var facts = [];
    var length = p.duration || (file && file.durationMs ? file.durationMs / 1000 : 0);
    if (length) facts.push(spoken(length));
    if (file && file.modifiedTime) facts.push(new Date(file.modifiedTime).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }));
    p.root.querySelector(".rp-title").textContent = p.title || "";
    el(p, "facts").innerHTML = facts.map(function (fact) { return '<span>' + esc(fact) + '</span>'; }).join("");
  }

  function loadFolder(p) {
    var id = p.info.folderId;
    if (p.folder && p.folder.folder.id === id) return;
    p.loadFolder(id).then(function (listing) {
      if (current !== p || !listing || !listing.folder || p.info.folderId !== id) return;
      p.folder = listing;
      showFolder(p);
    });
  }

  /** "Class 7", "Lecture 07" and "L7" all belong together. */
  function classNumber(name) {
    var m = /(?:^|[^a-z])(?:class|lecture|lec|session|day|l)[\s._#-]*0*(\d+)/i.exec(String(name || ""));
    return m ? m[1] : "";
  }

  function showFolder(p) {
    var files = p.folder.files || [];
    var videos = files.filter(function (f) { return /^video\//.test(f.mimeType || ""); });
    var at = videos.findIndex(function (f) { return f.id === p.id; });
    p.file = videos[at] || null;
    p.next = at >= 0 ? videos[at + 1] || null : null;
    var back = p.root.querySelector(".rp-back");
    back.textContent = "‹ " + p.folder.folder.name;
    back.setAttribute("href", p.folderHref(p.folder.folder.id));
    showAbout(p);
    showNext(p);
    showNotes(p, files.filter(function (f) { return f.mimeType === "application/pdf"; }));

    var side = el(p, "side");
    p.section.classList.toggle("has-side", videos.length > 1);
    if (videos.length < 2) { side.innerHTML = ""; return; }
    // Built once per folder, so changing class doesn't load the pictures again.
    if (p.listed !== p.folder) {
      p.listed = p.folder;
      side.innerHTML = '<div class="rp-side-in"><div class="rp-side-head"><h3>' + esc(p.folder.folder.name) + '</h3><span></span></div>' +
        '<ul class="rp-list">' + videos.map(function (f) {
          return '<li><a class="rp-item" href="' + esc(p.watchHref(f.id)) + '">' + thumbHtml(p.userId, f) +
            '<span class="rp-item-text"><span class="rp-item-title">' + esc(titleOf(f.name)) + '</span><span class="rp-item-meta"></span></span></a></li>';
        }).join("") + '</ul></div>';
    }
    side.querySelector(".rp-side-head span").textContent = at >= 0 ? (at + 1) + " of " + videos.length : videos.length + " classes";
    Array.prototype.forEach.call(side.querySelectorAll(".rp-item"), function (item, i) {
      if (i === at) item.setAttribute("aria-current", "true");
      else item.removeAttribute("aria-current");
      item.querySelector(".rp-item-meta").textContent = i === at ? "Now playing" : seenText(p.userId, videos[i]);
    });
    // Bring the open class into view inside the list, without moving the page.
    var list = side.firstChild;
    var now = side.querySelector('[aria-current="true"]');
    if (now) list.scrollTop = Math.max(0, now.offsetTop - list.clientHeight / 3);
  }

  /** Notes that share this class's number; without any, the folder's notes that aren't another class's. */
  function showNotes(p, notes) {
    var number = classNumber(p.title);
    var mine = number ? notes.filter(function (f) { return classNumber(f.name) === number; }) : [];
    var general = number ? notes.filter(function (f) { return !classNumber(f.name); }) : notes;
    var list = (mine.length ? mine : general).slice(0, 4);
    el(p, "notes").innerHTML = !notes.length ? "" : '<h3>' + (mine.length ? "Notes for this class" : "Notes") + '</h3><ul>' +
      list.map(function (f) { return '<li><a href="' + esc(p.fileHref(f.id)) + '" target="_blank" rel="noopener"><span class="materials-type-badge is-pdf" aria-hidden="true">PDF</span><span>' + esc(f.name.replace(/\.pdf$/i, "")) + '</span></a></li>'; }).join("") + '</ul>' +
      (notes.length > list.length ? '<a class="rp-more" href="' + esc(p.folderHref(p.folder.folder.id)) + '">All ' + notes.length + ' notes in ' + esc(p.folder.folder.name) + '</a>' : '');
  }

  /** Keeps the bar under this class's picture in the list up to date while it plays. */
  function showSeen(p) {
    var thumb = p.root.querySelector('.rp-item[aria-current="true"] .rp-thumb');
    var part = watchedPart(p.userId, p.id);
    if (!thumb || !part) return;
    var bar = thumb.querySelector(".rp-seen");
    if (bar) bar.firstChild.style.width = percent(part);
    else thumb.insertAdjacentHTML("beforeend", seenBar(part));
  }

  function showNext(p) {
    var node = p.video && el(p, "next");
    if (!node) return;
    node.hidden = !p.next;
    if (p.next) node.title = "Next: " + titleOf(p.next.name) + " (Shift+N)";
    showEnd(p);
  }

  /** After the last minute: the next class, one tap away. */
  function showEnd(p) {
    var box = el(p, "end");
    var on = Boolean(p.video && p.video.ended && p.next);
    p.stage.classList.toggle("is-ended", on);
    if (box.hidden === !on) return;
    box.hidden = !on;
    box.innerHTML = !on ? "" : '<div class="rp-end-card">' + thumbHtml(p.userId, p.next) +
      '<div class="rp-end-text"><p>Next class</p><strong>' + esc(titleOf(p.next.name)) + '</strong>' +
      '<div class="rp-end-actions"><button type="button" class="is-main" data-end="next">Play next</button><button type="button" data-end="again">Watch again</button></div></div></div>';
    if (!on) return;
    box.querySelector('[data-end="next"]').addEventListener("click", function () { goNext(p); });
    box.querySelector('[data-end="again"]').addEventListener("click", function () { toggle(p); });
  }

  function goNext(p) {
    if (p.next) window.location.hash = p.watchHref(p.next.id);
  }

  function openSpeeds(p, on) {
    var box = el(p, "speeds");
    if (!box || box.hidden === !on) return;
    box.hidden = !on;
    p.stage.classList.toggle("is-choosing", on);
    el(p, "speed").setAttribute("aria-expanded", String(on));
    if (on) box.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
    else if (box.contains(document.activeElement) || document.activeElement === document.body) el(p, "speed").focus({ preventScroll: true });
    active(p);
  }

  function showSpeed(p) {
    var node = el(p, "speed");
    node.value = String(p.speed);
    node.textContent = p.speed + "×";
    node.setAttribute("aria-label", "Speed: " + p.speed + "×");
    Array.prototype.forEach.call(el(p, "speeds").children, function (choice) { choice.setAttribute("aria-pressed", String(Number(choice.dataset.speed) === p.speed)); });
  }

  // ---- Actions ----
  function play(p) {
    var started = p.video.play();
    if (started && started.catch) started.catch(function () { if (current === p && p.video) busy(p, false); }); // blocked autoplay: the big button is there
  }

  function toggle(p) {
    if (!p.video || p.stopped) return;
    if (p.video.paused) play(p);
    else p.video.pause();
  }

  function isLoaded(p, t) {
    var ranges = p.video.buffered;
    for (var i = 0; i < ranges.length; i += 1) {
      if (t >= ranges.start(i) && t <= ranges.end(i) - 0.5) return true;
    }
    return false;
  }

  /** Shows the new time at once. With `soon`, waits a moment so quick skips become one request. */
  function seekTo(p, t, soon) {
    var video = p.video;
    if (!video || p.stopped || !video.duration) return;
    p.target = Math.max(0, Math.min(video.duration - 0.5, t));
    window.clearTimeout(p.seekTimer);
    var go = function () {
      p.seekTimer = 0;
      if (current === p && p.video === video && p.target !== null) video.currentTime = p.target;
    };
    if (soon && !isLoaded(p, p.target)) p.seekTimer = window.setTimeout(go, SEEK_WAIT_MS);
    else go();
    showTime(p);
    active(p);
  }

  function jump(p, seconds) {
    if (!p.video || p.stopped || !p.video.duration) return;
    var side = seconds < 0 ? "left" : "right";
    var now = Date.now();
    p.jumped = p.jumped && p.jumped.side === side && now - p.jumped.at < 900 ? { side: side, at: now, total: p.jumped.total + seconds } : { side: side, at: now, total: seconds };
    seekTo(p, (p.target === null ? p.video.currentTime : p.target) + seconds, true);
    flash(p, (p.jumped.total > 0 ? "+" : "-") + Math.abs(p.jumped.total) + " s", side);
  }

  function setVolume(p, volume) {
    p.volume = Math.max(0, Math.min(1, volume));
    p.muted = p.volume === 0;
    p.video.volume = p.volume;
    p.video.muted = p.muted;
    if (p.muted) p.volume = 0.5; // what unmuting goes back to
    showSound(p);
    saveTaste(p);
    active(p);
  }

  function mute(p) {
    p.muted = !p.video.muted;
    p.video.muted = p.muted;
    if (!p.muted) p.video.volume = p.volume;
    showSound(p);
    saveTaste(p);
    active(p);
  }

  function setSpeed(p, speed) {
    p.speed = speed;
    p.video.playbackRate = speed;
    showSpeed(p);
    saveTaste(p);
    active(p);
  }

  function fullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }

  function fullscreen(p) {
    var stage = p.stage;
    if (stage.classList.contains("is-filled")) return showFull(p, stage.classList.remove("is-filled"));
    if (fullscreenElement()) return (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    var request = stage.requestFullscreen || stage.webkitRequestFullscreen;
    if (!request) return showFull(p, stage.classList.add("is-filled"));
    var asked = request.call(stage);
    if (!asked || !asked.then) return undefined;
    asked.then(function () {
      // Phones: turn the picture sideways, like a video app does. Not every browser allows it.
      var wide = p.video && p.video.videoWidth > p.video.videoHeight;
      var turn = window.screen.orientation;
      if (wide && turn && turn.lock && window.matchMedia("(pointer: coarse)").matches) turn.lock("landscape").catch(function () {});
    }, function () { showFull(p, stage.classList.add("is-filled")); });
    return undefined;
  }

  function showFull(p) {
    var full = syncFull(p) || p.stage.classList.contains("is-filled");
    var node = p.video && el(p, "full");
    if (!node) return;
    node.innerHTML = icon(full ? "small" : "full");
    node.setAttribute("aria-label", full ? "Exit fullscreen (f)" : "Fullscreen (f)");
    node.title = full ? "Exit fullscreen (f)" : "Fullscreen (f)";
  }

  /** Safari says nothing when the server refuses it, and keeps asking. If a wait lasts, find out why. */
  function askWhy(p) {
    window.clearTimeout(p.whyTimer);
    p.whyTimer = window.setTimeout(function () {
      if (current !== p || p.stopped || !p.video || p.video.paused || p.video.readyState >= 3) return;
      store().checkRecording(p.id, p.info.play).catch(function (error) {
        if (current === p && !p.stopped && /^(PLAY|COURSE)_/.test((error && error.code) || "")) recover(p);
      });
    }, WHY_MS);
  }

  /** The video stopped loading: ask the server why, then resume, take over, or explain. */
  function recover(p) {
    var at = p.target || p.lastTime || (p.started ? 0 : null);
    store().checkRecording(p.id, p.info.play).then(function () {
      if (current !== p) return;
      if (!navigator.onLine || p.retries >= MAX_RETRIES) {
        fail(p, "The recording stopped loading. Check your connection and try again in a minute.", "Try again", function () { p.retries = 0; start(p, at, true); });
        return;
      }
      p.retries += 1;
      say(p, "Reconnecting…");
      window.setTimeout(function () { if (current === p) start(p, at, true); }, 2000 * (p.retries - 1));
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
    var target = event.target;
    var inStage = Boolean(target.closest && target.closest(".rp-stage") === p.stage);
    if (target.closest && target.closest(inStage ? "select" : "input, select, textarea, [contenteditable='true']")) return;
    var key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    var onButton = Boolean(target.closest && target.closest("button, a"));
    // Up, down, home and end scroll the page unless the student is using the player.
    var using = inStage || fullscreenElement() === p.stage || p.stage.classList.contains("is-filled");
    var speeds = el(p, "speeds");
    if (!speeds.hidden && key === "Escape") { openSpeeds(p, false); event.preventDefault(); return; }
    if (speeds.contains(target) && (key === "ArrowLeft" || key === "ArrowRight")) {
      var to = key === "ArrowLeft" ? target.previousElementSibling : target.nextElementSibling;
      if (to) to.focus();
      event.preventDefault();
      return;
    }
    if (key === "n" && event.shiftKey) { goNext(p); event.preventDefault(); return; }
    if (key === " " && onButton) return;
    if (key === " " || key === "k") toggle(p);
    else if (key === "j") jump(p, -10);
    else if (key === "l") jump(p, 10);
    else if (key === "ArrowLeft") jump(p, -5);
    else if (key === "ArrowRight") jump(p, 5);
    else if (key === "ArrowUp" && using) { setVolume(p, (p.video.muted ? 0 : p.video.volume) + 0.05); flash(p, Math.round(p.video.volume * 100) + "%"); }
    else if (key === "ArrowDown" && using) { setVolume(p, (p.video.muted ? 0 : p.video.volume) - 0.05); flash(p, (p.video.muted ? 0 : Math.round(p.video.volume * 100)) + "%"); }
    else if (key === "m") { mute(p); flash(p, p.muted ? "Muted" : "Sound on"); }
    else if (key === "f") fullscreen(p);
    else if (/^[0-9]$/.test(key)) seekTo(p, p.video.duration * Number(key) / 10);
    else if (key === "Home" && using) seekTo(p, 0);
    else if (key === "End" && using) seekTo(p, p.video.duration);
    else if (key === ">" || key === "<") {
      var next = SPEEDS[SPEEDS.indexOf(p.speed) + (key === ">" ? 1 : -1)];
      if (next) setSpeed(p, next);
      flash(p, p.speed + "×");
    } else if (key === "Escape" && p.stage.classList.contains("is-filled")) showFull(p, p.stage.classList.remove("is-filled"));
    else { if (inStage) active(p); return; }
    event.preventDefault();
  }

  function onFullscreen() {
    var p = current;
    // Someone made the bare video fullscreen: that would hide the name, so leave it.
    if (p && p.video && fullscreenElement() === p.video) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    if (p && p.stage) showFull(p);
  }

  function onLeave() {
    if (current && current.video) savePlace(current);
  }

  /** Headphone buttons, keyboard media keys and the phone's lock screen. */
  function mediaKeys(p) {
    var session = navigator.mediaSession;
    if (!session || !session.setActionHandler) return;
    if (p && window.MediaMetadata) session.metadata = new window.MediaMetadata({ title: p.title || "Class recording", artist: "AceIIIT" });
    if (!p) session.metadata = null;
    var actions = {
      play: function () { if (p.video) play(p); },
      pause: function () { if (p.video) p.video.pause(); },
      seekbackward: function () { jump(p, -10); },
      seekforward: function () { jump(p, 10); },
      seekto: function (details) { seekTo(p, details.seekTime); }
    };
    Object.keys(actions).forEach(function (name) {
      try { session.setActionHandler(name, p ? actions[name] : null); } catch (_e) { /* not offered here */ }
    });
  }

  /** Another class in the page that's already there: fullscreen and the list stay as they are. */
  function switchTo(p, id) {
    dropVideo(p);
    p.id = id;
    p.still = null;
    p.started = false;
    p.retries = p.broken = p.lastTime = p.duration = 0;
    p.jumped = null;
    p.title = "";
    if (p.folder) {
      p.title = titleOf((p.folder.files.find(function (f) { return f.id === id; }) || {}).name);
      showFolder(p);
      p.duration = p.file && p.file.durationMs ? p.file.durationMs / 1000 : 0;
    }
    if (!fullscreenElement()) window.scrollTo(0, 0);
    start(p, null, true);
  }

  /** opts: { id, userId, watchHref(id), folderHref(id), fileHref(id), loadFolder(id): Promise<listing or null> } */
  function mount(root, opts) {
    unmount();
    var taste = read("aceiiit_player");
    var p = {
      root: root, id: opts.id, userId: opts.userId || "", video: null, mark: null, timers: [],
      watchHref: opts.watchHref, folderHref: opts.folderHref, fileHref: opts.fileHref, loadFolder: opts.loadFolder,
      folder: null, file: null, next: null, title: "", swallow: false,
      retries: 0, broken: 0, tampers: 0, lastTime: 0, startAt: 0, duration: 0, target: null, still: null, started: false,
      speed: SPEEDS.indexOf(taste.speed) >= 0 ? taste.speed : 1,
      volume: taste.volume > 0 && taste.volume <= 1 ? taste.volume : 1,
      muted: taste.muted === true
    };
    current = p;
    root.innerHTML =
      '<section class="rp" aria-label="Class recording">' +
      '<div class="rp-main"><div class="rp-stage" data-rp="stage" tabindex="-1"></div>' +
      '<div class="rp-about"><h2 class="rp-title"></h2>' +
      '<div class="rp-meta"><a class="rp-back" href="' + esc(opts.folderHref("")) + '">‹ All recordings</a><span class="rp-facts" data-rp="facts"></span></div>' +
      '<div class="rp-notes" data-rp="notes"></div>' +
      '<p class="rp-note">Your name and ID are on this recording. Sharing it breaks the AceIIIT terms and can close your access.</p></div></div>' +
      '<aside class="rp-side" data-rp="side" aria-label="Classes in this folder"></aside>' +
      '</section>';
    p.section = root.firstChild;
    p.timers.push(window.setInterval(function () { moveMark(p); }, MOVE_MS));
    p.timers.push(window.setInterval(function () {
      if (!root.isConnected) unmount();
      else {
        checkMark(p);
        checkStuck(p);
      }
    }, CHECK_MS));
    var stage = el(p, "stage");
    ["pointermove", "pointerdown", "focusin"].forEach(function (name) {
      stage.addEventListener(name, function (event) { if (event.pointerType !== "touch" && p.video) active(p); });
    });
    stage.addEventListener("pointerleave", function (event) { if (event.pointerType === "mouse" && p.video) hide(p); });
    // A click outside the open speed list only closes it.
    stage.addEventListener("pointerdown", function (event) {
      p.swallow = false;
      if (!p.video || el(p, "speeds").hidden || event.target.closest('.rp-speeds, [data-rp="speed"]')) return;
      openSpeeds(p, false);
      p.swallow = true;
    }, true);
    window.addEventListener("pagehide", onLeave);
    document.addEventListener("keydown", onKey);
    document.addEventListener("fullscreenchange", onFullscreen);
    document.addEventListener("webkitfullscreenchange", onFullscreen);
    start(p, null, true); // they just chose this class
  }

  function unmount() {
    var p = current;
    if (!p) return;
    current = null;
    p.timers.forEach(function (t) { window.clearInterval(t); });
    window.removeEventListener("pagehide", onLeave);
    mediaKeys(null);
    document.removeEventListener("keydown", onKey);
    document.removeEventListener("fullscreenchange", onFullscreen);
    document.removeEventListener("webkitfullscreenchange", onFullscreen);
    dropVideo(p);
  }

  window.AceIIIT.recordingPlayer = {
    mount: mount,
    unmount: unmount,
    lastUnfinished: lastUnfinished,
    thumbHtml: thumbHtml,
    seenText: seenText,
    titleOf: titleOf,
    /** With a player on screen: shows this class in it (a page refresh changes nothing) and says true. */
    open: function (id) {
      if (!current || !current.root.isConnected) return false;
      if (current.id !== id) switchTo(current, id);
      return true;
    }
  };
})();
