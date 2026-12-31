// What a page looks like while its data is on the way: the real menu, title and tabs, with grey
// blocks where the data goes. The blocks sit in the pages' own layout classes, so they take the
// same room at every screen size. Markup only; app.js decides when to show it (renderSkeletonPage).
(function () {
  window.AceIIIT = window.AceIIIT || {};

  // Blocks further down pulse a little later, so the page breathes from top to bottom.
  var step = 0;

  /** One grey block. `size` is "width,height" in CSS units; the width shrinks to fit. */
  function block(size, extra) {
    var comma = size.lastIndexOf(","); // the width may be a CSS min(a,b)
    step += 1;
    return '<span class="skel' + (extra ? " " + extra : "") + '" style="width:' + size.slice(0, comma) + ";height:" + size.slice(comma + 1) + ";--i:" + (step % 12) + '"></span>';
  }

  /** Room for one of the drawn section icons; its size is in the CSS (.skel-icon). */
  function icon(extra) {
    return '<span class="skel skel-icon' + (extra ? " " + extra : "") + '"></span>';
  }

  function repeat(count, make) {
    var html = "";
    for (var i = 0; i < count; i += 1) html += make(i);
    return html;
  }

  /** Lines of text, the last one shorter. */
  function lines(count) {
    return '<span class="skel-lines">' + repeat(count, function (i) {
      return block((i === count - 1 && count > 1 ? 58 : 94 - (i % 3) * 8) + "%,12px");
    }) + "</span>";
  }

  function wait(label, html) {
    return '<div class="skel-group" aria-busy="true"><p class="sr-only" role="status">' + label + "</p>" +
      '<div aria-hidden="true">' + html + "</div></div>";
  }

  /** A list still loading inside a page (Studio tables, reports, notes). */
  function rows(label, count) {
    return wait(label, repeat(count || 5, function (i) {
      return '<div class="skel-row">' + block("38px,22px", "is-pill") + '<span class="skel-row-text">' + block((64 - (i % 3) * 12) + "%,13px") + block((40 - (i % 2) * 10) + "%,10px") + "</span>" + block("84px,30px", "is-pill skel-row-end") + "</div>";
    }));
  }

  /** Number tiles still loading (Studio analytics). */
  function tiles(label, count) {
    return wait(label, '<div class="skel-tiles">' + repeat(count || 4, function () {
      return '<div class="skel-tile">' + block("52%,24px") + block("76%,11px") + "</div>";
    }) + "</div>");
  }

  // ---- Whole pages ----
  function testRow() {
    return '<article class="dashboard-test-row"><div class="test-row-num">' + block("22px,16px") + "</div>" +
      '<div class="test-row-main skel-stack">' + block("72px,18px", "is-pill") + block("46%,20px") + block("70%,12px") + block("38%,11px") + "</div>" +
      '<div class="test-row-actions">' + block("128px,42px", "is-pill") + block("128px,42px", "is-pill") + block("92px,38px", "is-pill") + "</div></article>";
  }

  function railBlock(title, body) {
    return '<div class="rail-block"><div class="rail-header">' + icon("is-rail") + '<p class="section-label">' + title + "</p></div>" + body + "</div>";
  }

  /** The greeting and the mascot need no data, so they are the real ones (without the wave). */
  function dashboard(about) {
    return '<div class="dashboard-layout-shell">' +
      '<section class="dashboard-greeting-hero"><div class="dashboard-greeting-hero-content">' +
      '<div class="hero-eyebrow-row"><span class="section-label">DASHBOARD</span>' + block("170px,11px") + "</div>" +
      '<h1 class="hero-title">' + about.greeting + "<br>" + about.name + "</h1>" +
      '<p class="hero-subtitle">Your preparation, assessed.</p></div>' +
      '<section class="hero-progress is-empty"><h2 class="section-label">Your progress</h2>' + lines(2) + "</section>" +
      '<div class="dashboard-greeting-mascot" aria-hidden="true"><div class="mascot-art"><span class="mascot-shadow"></span><div class="mascot-figure">' +
      '<img class="mascot-body" src="assets/mascot/body.webp" width="420" height="394" alt="" fetchpriority="high" decoding="async"></div></div></div>' +
      "</section>" +
      '<div class="dashboard-next-up-hero"><div class="next-up-meta-bar"><div class="next-up-eyebrow-group">' + icon() + '<span class="next-up-eyebrow">NEXT UP</span></div>' + block("78px,20px", "is-pill") + "</div>" +
      '<div class="next-up-body"><div class="next-up-info skel-stack">' + block("54%,26px") + block("80%,13px") +
      '<div class="next-up-pills">' + block("128px,26px", "is-pill") + block("104px,26px", "is-pill") + block("96px,26px", "is-pill") + "</div></div>" +
      '<div class="next-up-cta-stack">' + block("170px,44px", "is-pill") + block("170px,44px", "is-pill") + "</div></div></div>" +
      // Phones show the notice here instead of in the rail (.dashboard-notice-stacked).
      '<section class="rail-block dashboard-notice-stacked"><div class="rail-header">' + icon("is-rail") + '<p class="section-label">NOTICE BOARD</p></div><div class="dashboard-notice-card">' + lines(2) + "</div></section>" +
      '<section class="dashboard-grid-asymmetric"><div class="dashboard-main-col">' +
      '<div class="available-tests-header"><div class="header-title-group">' + icon() + '<div><p class="section-label" style="margin: 0 0 2px;">EXAMINATION CATALOGUE</p>' +
      '<h2 class="editorial-section-heading">AVAILABLE TESTS</h2></div></div><div class="test-filter-tabs">' + block("min(250px,70vw),26px", "is-pill") + "</div></div>" +
      '<div class="dashboard-editorial-list dashboard-tests-list">' + repeat(4, testRow) + "</div></div>" +
      '<aside class="dashboard-sidebar-rail">' + railBlock("NOTICE BOARD", lines(3)) + '<div class="rail-divider"></div>' +
      railBlock("RECENT ACTIVITY", lines(4)) + '<div class="rail-divider"></div>' + railBlock("EXAM CALENDAR", block("100%,220px", "is-card")) + "</aside></section></div>";
  }

  function examRow() {
    return '<div class="dashboard-test-row exam-catalog-row"><div class="exam-catalog-main">' + block("22px,16px") +
      '<div class="exam-catalog-text skel-stack">' + block("min(240px,60%),19px") + block("min(200px,50%),22px", "is-pill") + "</div></div>" +
      '<div class="exam-catalog-cta">' + block("132px,42px", "is-pill") + "</div></div>";
  }

  function card(body) {
    return '<div class="skel-card skel-stack">' + body + "</div>";
  }

  function progress(sub) {
    if (sub === "reports") return card(repeat(6, function () { return block("100%,34px"); }));
    return '<div class="progress-kpis">' + repeat(6, function () {
      return '<div class="progress-kpi skel-stack">' + block("56px,26px") + block("90px,11px") + "</div>";
    }) + '</div><div class="progress-row">' + repeat(2, function () {
      return '<section class="progress-card skel-stack">' + block("120px,11px") + block("100%,180px", "is-card") + "</section>";
    }) + "</div>";
  }

  // The same words as the real pages (renderExams, renderProgress, renderUpdates, renderAccount).
  var SECTIONS = {
    exams: { label: "EXAMINATIONS", title: "EXAMINATION PLATFORM", first: "mock-tests", tabs: [["practice", "PRACTICE"], ["mock-tests", "MOCK TESTS"], ["live-tests", "LIVE TESTS"]], body: function (sub) {
      return sub === "practice" ? card(block("38%,20px") + lines(2) + block("170px,42px", "is-pill")) + card(block("44%,20px") + block("100%,150px", "is-card")) : repeat(5, examRow);
    } },
    progress: { label: "ANALYTICS &amp; REPORTS", title: "PREPARATION PROGRESS", first: "performance", tabs: [["performance", "PERFORMANCE"], ["reports", "REPORTS"]], body: progress },
    updates: { label: "ANNOUNCEMENTS &amp; CALENDAR", title: "OFFICIAL UPDATES", first: "notices", tabs: [["notices", "NOTICE BOARD"], ["events", "EXAM CALENDAR"]], body: function (sub) {
      return card(block("130px,24px", "is-pill") + block("52%,20px") + (sub === "events" ? block("100%,260px", "is-card") : lines(3)));
    } },
    account: { label: "STUDENT PORTAL", title: "ACCOUNT SETTINGS", first: "profile", tabs: [["profile", "PROFILE"], ["package", "PACKAGE"], ["security", "SECURITY"]], body: function () {
      return card(block("130px,12px") + block("34%,22px") + lines(2));
    } }
  };

  function section(view, sub) {
    var page = SECTIONS[view];
    var open = page.tabs.some(function (tab) { return tab[0] === sub; }) ? sub : page.first;
    return '<div class="page-section-shell"><header class="section-page-header"><span class="section-label">' + page.label + "</span><h1>" + page.title + "</h1>" +
      '<div class="section-sub-tabs">' + page.tabs.map(function (tab) {
        return '<a href="#' + view + "/" + tab[0] + '" class="sub-tab-btn' + (tab[0] === open ? " is-active" : "") + '">' + tab[1] + "</a>";
      }).join("") + "</div></header><main>" + page.body(open) + "</main></div>";
  }

  function results() {
    return '<section class="rs-page"><header class="rs-hero"><div class="rs-hero-text skel-stack">' + block("180px,11px") + block("min(360px,80%),32px") + block("min(420px,94%),13px") + "</div>" +
      '<div class="rs-hero-actions">' + block("140px,42px", "is-pill") + block("140px,42px", "is-pill") + "</div></header>" +
      '<div class="skel-card skel-kpis">' + repeat(6, function () { return '<div class="skel-stack">' + block("70%,11px") + block("52%,32px") + block("80%,10px") + "</div>"; }) + "</div>" +
      card(block("100%,16px", "is-pill") + block("50%,11px")) +
      '<div class="rs-row rs-top">' + card(block("130px,11px") + lines(4)) + card(block("130px,11px") + block("100%,120px", "is-card")) + "</div></section>";
  }

  function studio() {
    return '<header class="studio-topbar-banner"><div class="studio-topbar-inner"><div class="studio-title-group"><div class="brand-mark"><img src="assets/favicon-round.svg" alt="" class="brand-logo" /> AceIIIT Studio</div></div>' +
      block("min(240px,30vw),36px", "is-pill") + '<div class="studio-actions-wrapper"><a class="button button-secondary button-compact" href="#dashboard">Dashboard</a></div></div></header>' +
      '<section class="studio-layout-shell"><div class="skel-studio"><div class="skel-studio-nav">' + repeat(9, function (i) { return block((86 - (i % 3) * 14) + "%,30px"); }) + "</div>" +
      '<div class="skel-stack">' + card(block("30%,20px") + lines(2)) + card(repeat(7, function () { return block("100%,38px"); })) + "</div></div></section>";
  }

  window.AceIIIT.skeletons = {
    rows: rows,
    tiles: tiles,
    /** Which routes have a page skeleton; the rest load their own parts. */
    has: function (view) {
      return view === "dashboard" || view === "admin" || view === "admin-activity" || Boolean(SECTIONS[view]);
    },
    page: function (view, sub, about) {
      step = 0;
      if (view === "dashboard") return dashboard(about);
      if (view === "results") return results();
      if (view === "admin" || view === "admin-activity") return studio();
      return section(view, sub);
    }
  };
})();
