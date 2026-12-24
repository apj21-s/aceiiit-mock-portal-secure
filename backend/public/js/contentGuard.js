(function () {
  // Paid-content protection for the question-wise review and bookmarks (docs/CONTENT_PROTECTION.md).
  //
  // A web page can't stop a screenshot or a phone camera, so the aim is:
  //  - every screenshot names its owner: a tiled watermark (name, masked email, code, date) over
  //    the viewport while protected content is on screen, plus a faint dense layer of the code
  //    that survives cropping (raise contrast on a leaked image to read it);
  //  - no clean copies: printing shows a notice instead of the page, and copy / cut / drag /
  //    right-click are off inside protected areas (inputs such as bookmark notes still work);
  //  - evidence: blocked attempts are reported to the server as signals for an admin to review.
  // Admin accounts see the watermark but keep copy/print (they author the content).
  window.AceIIIT = window.AceIIIT || {};

  var FLUSH_MS = 4000;
  var TAMPER_CHECK_MS = 2000;
  var TOAST_GAP_MS = 4000;
  var ALLOW_SELECTOR = "input, textarea, select, [contenteditable='true'], [data-cg-allow]";

  var context = null; // { watermark, code, name, email, exempt }
  var contextPromise = null;
  var active = null; // { root, kind, attemptId, handlers, observers, timers }
  var pending = [];
  var flushTimer = null;
  var lastToastAt = 0;
  var reported = {};

  function store() {
    return window.AceIIIT.__store || window.AceIIIT.store || null;
  }

  function currentUser() {
    var s = store();
    try {
      return s && s.getCurrentUser ? s.getCurrentUser() : null;
    } catch (_e) {
      return null;
    }
  }

  function maskEmail(email) {
    var value = String(email || "");
    var at = value.indexOf("@");
    if (at < 1) return "";
    var local = value.slice(0, at);
    // Fixed "***" so the mask doesn't reveal the length of the address.
    return (local.length <= 2 ? local.charAt(0) : local.slice(0, 2)) + "***" + value.slice(at);
  }

  /** Loads (once) the watermark details; falls back to the locally known user when offline. */
  function loadContext() {
    if (context) return Promise.resolve(context);
    if (contextPromise) return contextPromise;
    var s = store();
    var request = s && s.getContentGuardContext ? s.getContentGuardContext() : Promise.reject(new Error("no store"));
    contextPromise = request
      .then(function (data) {
        context = data || null;
        return context;
      })
      .catch(function () {
        var user = currentUser() || {};
        return {
          watermark: true,
          code: "",
          name: String(user.name || ""),
          email: maskEmail(user.email),
          exempt: user.role === "admin",
        };
      })
      .then(function (ctx) {
        contextPromise = null;
        return ctx;
      });
    return contextPromise;
  }

  function resetForUser() {
    context = null;
    contextPromise = null;
  }

  // ---------------------------------------------------------------------------
  // Signals
  // ---------------------------------------------------------------------------
  function report(type, detail, onceKey) {
    if (onceKey) {
      if (reported[onceKey]) return;
      reported[onceKey] = true;
    }
    var event = { type: type };
    if (active && active.attemptId && /^[a-f0-9]{24}$/i.test(String(active.attemptId))) event.attemptId = String(active.attemptId);
    if (detail) event.detail = String(detail).slice(0, 120);
    pending.push(event);
    if (pending.length > 60) pending = pending.slice(-60);
    if (!flushTimer) flushTimer = window.setTimeout(flush, FLUSH_MS);
  }

  function flush(keepalive) {
    if (flushTimer) window.clearTimeout(flushTimer);
    flushTimer = null;
    if (!pending.length) return;
    var s = store();
    if (!s || !s.postContentGuardEvents || !currentUser()) {
      pending = [];
      return;
    }
    var batch = pending.splice(0, 20);
    Promise.resolve(s.postContentGuardEvents(batch, keepalive === true)).catch(function () {});
    if (pending.length) flushTimer = window.setTimeout(flush, FLUSH_MS);
  }

  function notify(message) {
    var now = Date.now();
    if (now - lastToastAt < TOAST_GAP_MS) return;
    lastToastAt = now;
    if (typeof window.showSaveChip === "function") window.showSaveChip(message);
  }

  // ---------------------------------------------------------------------------
  // Watermark
  // ---------------------------------------------------------------------------
  function xmlEscape(value) {
    return String(value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[ch];
    });
  }

  function svgUrl(svg) {
    return 'url("data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) + '")';
  }

  function today() {
    try {
      return new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
    } catch (_e) {
      return new Date().toISOString().slice(0, 10);
    }
  }

  function watermarkLines(ctx) {
    var first = [ctx.name, ctx.email].filter(Boolean).join(" · ");
    var second = [ctx.code ? "ID " + ctx.code : "", "AceIIIT", today()].filter(Boolean).join(" · ");
    return [first || "AceIIIT", second];
  }

  /** Visible diagonal tile (two lines) and a dense micro tile of just the code. */
  function watermarkBackground(ctx) {
    var lines = watermarkLines(ctx);
    var big =
      '<svg xmlns="http://www.w3.org/2000/svg" width="460" height="260">' +
      '<g transform="rotate(-24 230 130)" font-family="Arial, Helvetica, sans-serif" font-weight="600" fill="rgb(120,120,130)" text-anchor="middle">' +
      '<text x="230" y="124" font-size="17">' + xmlEscape(lines[0]) + "</text>" +
      '<text x="230" y="148" font-size="13">' + xmlEscape(lines[1]) + "</text>" +
      "</g></svg>";
    var microText = ctx.code || lines[0];
    var micro =
      '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="44">' +
      '<text x="4" y="14" font-family="Arial, Helvetica, sans-serif" font-size="9" fill="rgb(90,90,90)">' + xmlEscape(microText) + "</text>" +
      '<text x="64" y="36" font-family="Arial, Helvetica, sans-serif" font-size="9" fill="rgb(90,90,90)">' + xmlEscape(microText) + "</text>" +
      "</svg>";
    return { big: svgUrl(big), micro: svgUrl(micro) };
  }

  function buildOverlay(ctx) {
    var overlay = document.createElement("div");
    overlay.id = "cg-watermark";
    overlay.className = "cg-watermark";
    overlay.setAttribute("aria-hidden", "true");
    var bg = watermarkBackground(ctx);
    var big = document.createElement("div");
    big.className = "cg-watermark-layer cg-watermark-big";
    big.style.backgroundImage = bg.big;
    var micro = document.createElement("div");
    micro.className = "cg-watermark-layer cg-watermark-micro";
    micro.style.backgroundImage = bg.micro;
    overlay.appendChild(big);
    overlay.appendChild(micro);
    return overlay;
  }

  function overlayLooksIntact(overlay) {
    if (!overlay || !overlay.isConnected) return false;
    var style = window.getComputedStyle(overlay);
    if (style.display === "none" || style.visibility === "hidden") return false;
    // Off screen the overlay is deliberately transparent (is-visible off): only judge opacity when shown.
    if (overlay.classList.contains("is-visible") && Number(style.opacity) < 0.5) return false;
    var big = overlay.querySelector(".cg-watermark-big");
    if (!big) return false;
    var bigStyle = window.getComputedStyle(big);
    return bigStyle.display !== "none" && bigStyle.visibility !== "hidden" && Number(bigStyle.opacity) >= 0.02 && bigStyle.backgroundImage !== "none";
  }

  function ensureOverlay() {
    if (!active || !active.ctx || !active.ctx.watermark) return;
    // Printing hides the page and the watermark on purpose (portal.css): that isn't tampering.
    if (window.matchMedia && window.matchMedia("print").matches) return;
    var overlay = active.overlay;
    if (overlayLooksIntact(overlay)) return;
    // Safety stop: an extension fighting the overlay (or a bug) must never spin the page.
    var now = Date.now();
    active.rebuilds = (active.rebuilds || []).filter(function (t) { return now - t < 5000; });
    if (active.rebuilds.length >= 10) return;
    active.rebuilds.push(now);
    if (overlay) {
      // It existed and was removed or hidden: someone edited the page (DevTools / extension).
      report("watermark_tamper", "", "tamper:" + (active.attemptId || active.kind));
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }
    active.overlay = buildOverlay(active.ctx);
    active.overlay.classList.toggle("is-visible", Boolean(active.inView));
    document.body.appendChild(active.overlay);
    if (active.mutationObserver) active.mutationObserver.observe(active.overlay, { attributes: true, childList: true, subtree: true });
  }

  function setInView(inView) {
    if (!active) return;
    active.inView = inView;
    if (active.overlay) active.overlay.classList.toggle("is-visible", inView);
  }

  // ---------------------------------------------------------------------------
  // Blocking
  // ---------------------------------------------------------------------------
  function insideProtected(target) {
    if (!active || !target) return false;
    var el = target.nodeType === 1 ? target : target.parentElement;
    if (!el || !el.closest) return false;
    if (el.closest(ALLOW_SELECTOR)) return false;
    if (active.root.contains(el)) return true;
    // Image lightbox, bookmark study session and similar layers are appended to <body>.
    return Boolean(el.closest(".bmx-session, .bmx-sheet, .image-lightbox, [data-cg-protect]"));
  }

  function protectedNoun() {
    return active && active.kind === "course" ? "class recordings" : "paid solutions";
  }

  function bindHandlers() {
    var h = {};
    h.copy = function (event) {
      if (!insideProtected(event.target) && !selectionInsideProtected()) return;
      event.preventDefault();
      report("copy_attempt", event.type);
      notify("Copying is turned off for " + protectedNoun() + ".");
    };
    h.contextmenu = function (event) {
      if (!insideProtected(event.target)) return;
      event.preventDefault();
      // Holding a finger on a class plays it at 2x (recordingPlayer.js); phones also call that this.
      if (event.pointerType === "touch" && event.target.closest && event.target.closest(".rp-stage")) return;
      report("context_menu", event.target && event.target.tagName === "IMG" ? "image" : "");
    };
    h.dragstart = function (event) {
      if (insideProtected(event.target)) event.preventDefault();
    };
    h.keydown = function (event) {
      var key = String(event.key || "").toLowerCase();
      var mod = event.ctrlKey || event.metaKey;
      if (mod && (key === "p" || key === "s")) {
        event.preventDefault();
        report(key === "p" ? "print_attempt" : "blocked_shortcut", key === "p" ? "ctrl+p" : "ctrl+s");
        notify(key === "p" ? "Printing is turned off for " + protectedNoun() + "." : "Saving this page is turned off.");
      } else if (mod && event.shiftKey && (key === "s" || key === "4" || key === "3" || key === "5")) {
        // Windows Snipping (Win+Shift+S) and macOS screenshot shortcuts, where the browser sees them.
        report("screenshot_key", (event.metaKey ? "meta" : "ctrl") + "+shift+" + key);
      }
    };
    h.keyup = function (event) {
      if (String(event.key || "").toLowerCase() === "printscreen") {
        report("screenshot_key", "printscreen");
        notify("Screenshots carry your name and ID.");
      }
    };
    h.beforeprint = function () {
      report(document.body.classList.contains("bmx-printing") ? "bookmark_print" : "print_attempt", "dialog");
    };
    h.pagehide = function () {
      flush(true);
    };
    h.visibility = function () {
      if (document.visibilityState === "hidden") flush(true);
    };
    h.hashchange = function () {
      // Leaving the page that asked for protection (renderRoute also calls onRoute).
      if (active && !active.root.isConnected) release();
    };

    document.addEventListener("copy", h.copy, true);
    document.addEventListener("cut", h.copy, true);
    document.addEventListener("contextmenu", h.contextmenu, true);
    document.addEventListener("dragstart", h.dragstart, true);
    document.addEventListener("keydown", h.keydown, true);
    document.addEventListener("keyup", h.keyup, true);
    document.addEventListener("visibilitychange", h.visibility);
    window.addEventListener("beforeprint", h.beforeprint);
    window.addEventListener("pagehide", h.pagehide);
    window.addEventListener("hashchange", h.hashchange);
    return h;
  }

  function unbindHandlers(h) {
    if (!h) return;
    document.removeEventListener("copy", h.copy, true);
    document.removeEventListener("cut", h.copy, true);
    document.removeEventListener("contextmenu", h.contextmenu, true);
    document.removeEventListener("dragstart", h.dragstart, true);
    document.removeEventListener("keydown", h.keydown, true);
    document.removeEventListener("keyup", h.keyup, true);
    document.removeEventListener("visibilitychange", h.visibility);
    window.removeEventListener("beforeprint", h.beforeprint);
    window.removeEventListener("pagehide", h.pagehide);
    window.removeEventListener("hashchange", h.hashchange);
  }

  function selectionInsideProtected() {
    var selection = window.getSelection ? window.getSelection() : null;
    if (!selection || !selection.rangeCount || selection.isCollapsed) return false;
    return insideProtected(selection.anchorNode) || insideProtected(selection.focusNode);
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------
  /**
   * Protects `root` until the route changes. Idempotent for the same root.
   * opts: { kind: "review" | "bookmarks" | "course", attemptId }
   */
  function protect(root, opts) {
    if (!root || !document.body) return;
    opts = opts || {};
    if (active && active.root === root) return;
    release();
    var session = { root: root, kind: opts.kind || "review", attemptId: opts.attemptId || "", ctx: null, overlay: null, inView: true, handlers: null, observers: [], timers: [] };
    active = session;
    root.classList.add("cg-protected");

    loadContext().then(function (ctx) {
      if (active !== session) return;
      session.ctx = ctx;
      if (!ctx.exempt) {
        document.body.classList.add("content-guard-active");
        session.handlers = bindHandlers();
      } else {
        root.classList.add("cg-exempt");
      }
      if (!ctx.watermark) return;
      ensureOverlay();
      if (typeof window.IntersectionObserver === "function") {
        var io = new window.IntersectionObserver(function (entries) {
          setInView(entries.some(function (entry) { return entry.isIntersecting; }));
        });
        io.observe(root);
        session.observers.push(io);
      }
      if (typeof window.MutationObserver === "function") {
        var mo = new window.MutationObserver(function () {
          if (active === session) ensureOverlay();
        });
        mo.observe(document.body, { childList: true });
        mo.observe(session.overlay, { attributes: true, childList: true, subtree: true });
        session.mutationObserver = mo;
        session.observers.push(mo);
      }
      session.timers.push(window.setInterval(function () {
        if (active !== session) return;
        if (!root.isConnected) return release();
        ensureOverlay();
      }, TAMPER_CHECK_MS));
    });
  }

  function release() {
    var session = active;
    if (!session) return;
    active = null;
    flush();
    unbindHandlers(session.handlers);
    session.observers.forEach(function (o) { try { o.disconnect(); } catch (_e) {} });
    session.timers.forEach(function (t) { window.clearInterval(t); });
    if (session.overlay && session.overlay.parentNode) session.overlay.parentNode.removeChild(session.overlay);
    if (session.root) session.root.classList.remove("cg-protected", "cg-exempt");
    document.body.classList.remove("content-guard-active");
  }

  /** Called by renderRoute before each page render. */
  function onRoute(view, parts, user) {
    if (!user) {
      release();
      resetForUser();
      reported = {};
      return;
    }
    var onBookmarks = view === "resources" && ((parts && parts[1]) || "bookmarks") === "bookmarks";
    if (active && active.kind === "bookmarks" && !onBookmarks) release();
    if (active && active.kind === "course" && !(view === "resources" && parts && parts[1] === "class")) release();
    if (active && active.kind === "review" && view !== "results") release();
  }

  /**
   * Bookmark print sheets: stamps the owner on every printed page (a fixed element repeats on
   * each page) and a "printed for" line, then records the print. Printing itself stays allowed.
   */
  function stampPrintSheet(docEl, count) {
    if (!docEl) return;
    loadContext().then(function (ctx) {
      if (!docEl.isConnected) return;
      var lines = watermarkLines(ctx);
      // Inline SVG pattern, not a CSS background: the print stylesheet clears every background.
      var stamp = document.createElement("div");
      stamp.className = "cg-print-stamp";
      stamp.setAttribute("aria-hidden", "true");
      stamp.innerHTML =
        '<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">' +
        '<defs><pattern id="cg-print-pattern" width="460" height="260" patternUnits="userSpaceOnUse">' +
        '<g transform="rotate(-24 230 130)" font-family="Arial, Helvetica, sans-serif" font-weight="600" fill="#6b6b75" text-anchor="middle">' +
        '<text x="230" y="124" font-size="17">' + xmlEscape(lines[0]) + "</text>" +
        '<text x="230" y="148" font-size="13">' + xmlEscape(lines[1]) + "</text>" +
        "</g></pattern></defs>" +
        '<rect width="100%" height="100%" fill="url(#cg-print-pattern)"/></svg>';
      var old = docEl.querySelector(".cg-print-stamp");
      if (old) old.remove();
      docEl.appendChild(stamp);
      var foot = document.createElement("p");
      foot.className = "cg-print-footer";
      foot.textContent = "Printed for " + lines[0] + " · " + lines[1] + " · for personal study only. Sharing this file breaks the AceIIIT terms.";
      docEl.appendChild(foot);
      report("bookmark_print", String(count || 0) + " questions");
    });
  }

  window.AceIIIT.contentGuard = {
    protect: protect,
    release: release,
    onRoute: onRoute,
    stampPrintSheet: stampPrintSheet,
    prefetch: function () { loadContext(); },
    // For the class recording player, which draws the same details over the video itself.
    context: loadContext,
    watermarkLines: watermarkLines,
    watermarkTile: function (ctx) { return watermarkBackground(ctx).big; },
    report: report,
    // Exposed for tests and the admin docs.
    _watermarkLines: watermarkLines,
    _maskEmail: maskEmail,
  };
})();
