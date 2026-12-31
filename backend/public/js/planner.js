// The mock planner: a month, the plans of the picked day, and the sheet that plans a mock.
// A planned day is circled in gold pencil, as on a paper calendar; completed ones get a tick,
// missed ones a dotted circle, the exam day a red one. The day's own text says the same in words.
// app.js puts html() on a page and then calls show() with the data. The sheet sits outside #app,
// so a background redraw of the page never closes it.
(function () {
  window.AceIIIT = window.AceIIIT || {};

  var REMINDERS = [[10, "10 minutes before"], [30, "30 minutes before"], [60, "1 hour before"], [1440, "1 day before"]];
  var USUAL_TIME = 19 * 60;
  // Two loose circles, so neighbouring days don't look stamped.
  var CIRCLES = ["M58 7C30 1 6 20 7 50c1 29 21 45 46 43 27-2 42-22 40-47C91 21 71 6 42 10", "M40 8C16 14 4 34 8 58c4 24 24 37 48 34 25-4 39-24 36-48C89 20 68 5 36 13"];

  var ctx = null;
  var picked = null;   // the day whose plans are shown
  var month = null;    // the first of the month on screen
  var asking = "";     // the plan whose Delete was pressed once
  var justPlanned = ""; // its circle is drawn once
  var draft = null;
  var dialog = null;

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  // ---- Days and times ----
  function dayFrom(value, offset) {
    var date = value ? new Date(value) : new Date();
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() + (offset || 0));
    return date;
  }

  function sameDay(a, b) {
    return dayFrom(a).getTime() === dayFrom(b).getTime();
  }

  function minutesOf(date) {
    return date.getHours() * 60 + date.getMinutes();
  }

  function timeText(date) {
    return date.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });
  }

  function dayText(date) {
    return date.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" });
  }

  function nearDay(date) {
    return sameDay(date, dayFrom()) ? "Today" : sameDay(date, dayFrom(null, 1)) ? "Tomorrow" : "";
  }

  function dateValue(date) {
    return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
  }

  /** The half hours of a day that can still be planned with a reminder; `keep` stays offered. */
  function timesOn(day, keep) {
    var minutes = [];
    for (var m = 5 * 60; m <= 23 * 60 + 30; m += 30) minutes.push(m);
    if (keep != null && minutes.indexOf(keep) === -1) minutes.push(keep);
    return minutes.sort(function (a, b) { return a - b; }).map(function (value) {
      var date = new Date(day);
      date.setHours(0, value, 0, 0);
      return date;
    }).filter(function (date) {
      return date.getTime() - Date.now() > 11 * 60000;
    });
  }

  // ---- Plans ----
  function nameOf(plan) {
    return (plan.test && plan.test.title) || plan.title || "Planned mock";
  }

  function plansOn(day) {
    return ctx.events.filter(function (plan) { return sameDay(plan.plannedAt, day); });
  }

  function planById(id) {
    return ctx.events.filter(function (plan) { return plan.id === id; })[0] || null;
  }

  function circle(kind, seed, draw) {
    return '<svg class="mp-circle is-' + kind + (draw ? " is-drawn" : "") + '" viewBox="0 0 100 100" aria-hidden="true">' +
      '<path' + (draw ? ' pathLength="1"' : "") + ' d="' + CIRCLES[seed % 2] + '"/>' +
      (kind === "completed" ? '<path class="mp-tick" d="M62 80l12 14 26-34"/>' : "") + "</svg>";
  }

  function statusText(plan) {
    if (plan.status === "completed") return "Completed";
    if (plan.status === "missed") return "Missed";
    if (plan.status === "ongoing") return "In progress";
    if (plan.failureReason) return "Planned. The reminder email could not be sent.";
    if (plan.sentAt) return "Reminder sent";
    var at = new Date(plan.remindAt);
    return "Reminder " + (sameDay(at, plan.plannedAt) ? "at " : (nearDay(at) || dayText(at)) + ", ") + timeText(at);
  }

  function planHtml(plan) {
    var id = escapeHtml(plan.id);
    var actions;
    if (asking === plan.id) {
      actions = '<button type="button" class="mp-link is-danger" data-mp-delete="' + id + '">Delete plan</button>' +
        '<button type="button" class="mp-link is-quiet" data-mp-keep>Keep it</button>';
    } else if (plan.status === "completed") {
      actions = plan.completedAttempt ? '<button type="button" class="mp-link" data-mp-result="' + escapeHtml(plan.completedAttempt.id) + '">See result</button>' : "";
    } else if (plan.status === "missed") {
      actions = '<button type="button" class="mp-link" data-mp-change="' + id + '">Plan it again</button>' +
        '<button type="button" class="mp-link is-quiet" data-mp-ask="' + id + '">Delete</button>';
    } else {
      actions = (ctx.canStart(plan) ? '<button type="button" class="mp-link" data-mp-start="' + escapeHtml(plan.mockId) + '">' + (plan.status === "ongoing" ? "Continue" : "Start now") + "</button>" : "") +
        (plan.status === "ongoing" ? "" : '<button type="button" class="mp-link is-quiet" data-mp-change="' + id + '">Change</button>') +
        '<button type="button" class="mp-link is-quiet" data-mp-ask="' + id + '">Delete</button>';
    }
    return '<li class="mp-plan"><span class="mp-time">' + timeText(new Date(plan.plannedAt)) + "</span>" +
      "<div><strong>" + escapeHtml(nameOf(plan)) + '</strong><p>' + escapeHtml(statusText(plan)) + "</p>" +
      (plan.notes ? "<p>" + escapeHtml(plan.notes) + "</p>" : "") +
      '<div class="mp-actions">' + actions + "</div></div></li>";
  }

  // ---- The month and the day ----
  function root() {
    return document.querySelector("[data-mock-planner]");
  }

  /** The next plans and the exam day, on the calendar's own page. */
  function soonHtml(today) {
    var rows = ctx.events.filter(function (plan) { return plan.status === "planned" && dayFrom(new Date(plan.plannedAt)) >= today; })
      .sort(function (a, b) { return new Date(a.plannedAt) - new Date(b.plannedAt); }).slice(0, 4)
      .map(function (plan, i) { return { day: new Date(plan.plannedAt), name: nameOf(plan), when: window.AceIIIT.planner.whenText(plan.plannedAt), mark: circle("planned", i) }; });
    if (ctx.examDay && dayFrom(new Date(ctx.examDay)) >= today) {
      var exam = new Date(ctx.examDay);
      rows.push({ day: exam, name: ctx.examLabel, when: "Exam day, " + dayText(exam), mark: circle("exam", 0) });
    }
    if (!rows.length) return "";
    return '<section class="mp-soon"><h3>Coming up</h3><ul>' + rows.map(function (row) {
      return '<li><button type="button" data-mp-day="' + dateValue(row.day) + '"><b>' + row.day.getDate() + row.mark + "</b><span><strong>" + escapeHtml(row.name) + "</strong>" + escapeHtml(row.when) + "</span></button></li>";
    }).join("") + "</ul></section>";
  }

  // "Plan a mock": the student runs over the button, the letters hop out of the way, the flag goes up.
  var RUN = "Plan a mock".split("").map(function (letter, i) {
    return '<span class="mp-hop" aria-hidden="true" style="--i:' + i + '">' + (letter === " " ? "&nbsp;" : letter) + "</span>";
  }).join("") + '<span class="mp-track" aria-hidden="true"><svg viewBox="-14 -46 28 48" fill="none">' + window.AceIIIT.studentFigure + "</svg></span>" +
    '<svg class="mp-goal" viewBox="0 0 24 32" fill="none" aria-hidden="true"><path d="M4 31V3" stroke="#14110f" stroke-width="2.4" stroke-linecap="round"/><path d="M5 3q8-3 16 0l-4 6 4 6q-8 3-16 0z" fill="#b42318"/></svg><i class="mp-pop" aria-hidden="true"></i>';

  var wholeMonth = false; // phones show the picked week until the student asks for the month
  var turned = false; // the month was just changed: the page turns

  function draw() {
    var el = root();
    if (!el || !ctx) return;
    var active = el.contains(document.activeElement) ? document.activeElement : null;
    var focus = active ? (active.dataset.mpDay ? '[data-mp-day="' + active.dataset.mpDay + '"]' : active.dataset.mpMonth ? '[data-mp-month="' + active.dataset.mpMonth + '"]' : "") : "";
    var today = dayFrom();
    var first = dayFrom(month, -((month.getDay() + 6) % 7));
    var cells = "";
    var weekDay = picked.getMonth() === month.getMonth() && picked.getFullYear() === month.getFullYear() ? picked : month;
    var week = Math.floor((weekDay.getDate() - 1 + (month.getDay() + 6) % 7) / 7);
    for (var i = 0; i < 42; i += 1) {
      var day = dayFrom(first, i);
      if (i >= 35 && i % 7 === 0 && day.getMonth() !== month.getMonth()) break;
      var plans = plansOn(day);
      var main = plans.filter(function (p) { return p.status === "planned" || p.status === "ongoing"; })[0] || plans[0];
      var isExam = ctx.examDay && sameDay(day, ctx.examDay);
      cells += '<button type="button" class="mp-day' + (day < today ? " is-past" : "") + (sameDay(day, today) ? " is-today" : "") + (sameDay(day, picked) ? " is-picked" : "") + (Math.floor(i / 7) === week ? "" : " is-other-week") + '" data-mp-day="' + dateValue(day) + '"' +
        (sameDay(day, picked) ? ' aria-pressed="true"' : ' aria-pressed="false"') +
        ' aria-label="' + escapeHtml(dayText(day) + plans.map(function (p) { return ", " + nameOf(p) + " " + (p.status === "ongoing" ? "in progress" : p.status); }).join("") + (isExam ? ", exam day" : "")) + '">' +
        day.getDate() + (isExam ? circle("exam", 0) : main ? circle(main.status === "ongoing" ? "planned" : main.status, day.getDate(), main.id === justPlanned) : "") + "</button>";
    }
    var list = plansOn(picked);
    var examPicked = ctx.examDay && sameDay(picked, ctx.examDay);
    var exam = ctx.examDay ? new Date(ctx.examDay) : null;
    var daysLeft = exam ? Math.round((dayFrom(exam) - today) / 86400000) : -1;
    var monthsLeft = exam ? (exam.getFullYear() - month.getFullYear()) * 12 + exam.getMonth() - month.getMonth() : null;
    el.innerHTML =
      '<section class="mp-month' + (wholeMonth ? " is-whole" : "") + (turned ? " is-turned" : "") + '" aria-label="Calendar"><div class="mp-picture' + (month.getMonth() > 9 ? " is-night" : "") + '">' +
      window.AceIIIT.calendarScene(month.getMonth(), monthsLeft) +
      (daysLeft >= 0 ? "<p><strong>" + (daysLeft || "Today") + "</strong> " + (daysLeft ? (daysLeft === 1 ? "day" : "days") + " to " : "is ") + escapeHtml(ctx.examLabel) + "</p>" : "") + '</div><div class="mp-month-head"><h3>' + month.toLocaleDateString("en-IN", { month: "long", year: "numeric" }) + "</h3>" +
      '<button type="button" data-mp-month="-1" aria-label="Previous month">&lsaquo;</button><button type="button" data-mp-month="1" aria-label="Next month">&rsaquo;</button></div>' +
      '<div class="mp-grid">' + ["M", "T", "W", "T", "F", "S", "S"].map(function (d) { return '<small aria-hidden="true">' + d + "</small>"; }).join("") + cells + "</div>" +
      '<button type="button" class="mp-link is-quiet mp-unfold" data-mp-unfold aria-expanded="' + wholeMonth + '">' + (wholeMonth ? "Show one week" : "Show the month") + "</button></section>" +
      '<section class="mp-agenda" aria-label="Plans of the day"><h3>' + (nearDay(picked) || picked.toLocaleDateString("en-IN", { weekday: "long" })) + "</h3>" +
      '<p class="mp-date">' + (nearDay(picked) ? dayText(picked) : picked.toLocaleDateString("en-IN", { day: "numeric", month: "long" })) + "</p>" +
      (examPicked ? '<p class="mp-empty">' + escapeHtml(ctx.examLabel) + " exam day.</p>" : "") +
      (list.length ? "<ul>" + list.map(planHtml).join("") + "</ul>" : examPicked ? "" : '<p class="mp-empty">' + (picked < today ? "Nothing was planned." : "Nothing planned.") + "</p>") +
      (picked < today || examPicked ? "" : ctx.mocks.length ? '<button type="button" class="button button-primary mp-main mp-run" data-mp-new aria-label="Plan a mock">' + RUN + "</button>" : '<p class="mp-empty">No mock is open for planning yet.</p>') +
      "</section>" + (el.closest(".plan-page") ? soonHtml(today) : "");
    justPlanned = "";
    turned = false;
    if (focus && el.querySelector(focus)) el.querySelector(focus).focus({ preventScroll: true });
  }

  function pick(day) {
    picked = dayFrom(day);
    month = new Date(picked.getFullYear(), picked.getMonth(), 1);
    asking = "";
  }

  // ---- The sheet ----
  function sheet() {
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.className = "mp-dialog";
    dialog.setAttribute("aria-labelledby", "mp-dialog-title");
    document.body.appendChild(dialog);
    dialog.addEventListener("click", onSheetClick);
    dialog.addEventListener("change", onSheetChange);
    dialog.addEventListener("input", function (event) {
      if (event.target.matches("textarea")) draft.notes = event.target.value;
    });
    dialog.addEventListener("cancel", function (event) {
      if (draft && draft.saving) event.preventDefault();
    });
    // Exam and page shortcuts must not hear keys typed here.
    dialog.addEventListener("keydown", function (event) { event.stopPropagation(); });
    dialog.addEventListener("close", function () {
      draft = null;
      draw();
    });
    window.addEventListener("hashchange", function () { if (dialog.open) dialog.close(); });
    return dialog;
  }

  /** Opens the form: `plan` to change one (or plan a missed one again), else for a mock and day. */
  function openForm(plan, mockId, day) {
    if (!ctx.mocks.length) return;
    var start = dayFrom(day);
    if (start < dayFrom() || !timesOn(start).length) start = timesOn(dayFrom()).length ? dayFrom() : dayFrom(null, 1);
    var again = plan && plan.status === "missed";
    draft = {
      id: plan ? plan.id : "",
      again: again,
      mockId: (plan && plan.mockId) || mockId || ctx.mocks[0].id,
      day: start,
      minutes: plan ? minutesOf(new Date(plan.plannedAt)) : USUAL_TIME,
      reminder: plan ? plan.reminder : 60,
      notes: plan ? plan.notes : "",
      subjectFocus: plan ? plan.subjectFocus : [],
      withNotes: Boolean(plan && plan.notes),
      saving: false
    };
    draft.keep = draft.minutes;
    if (!ctx.mocks.some(function (mock) { return mock.id === draft.mockId; })) draft.mockId = ctx.mocks[0].id;
    showWeekOf(start);
    drawForm(true);
    if (!sheet().open) sheet().showModal();
  }

  function showWeekOf(day) {
    draft.week = day > dayFrom(null, 6) ? day : dayFrom();
  }

  function options(list, current) {
    return list.map(function (item) {
      return '<option value="' + escapeHtml(item[0]) + '"' + (String(item[0]) === String(current) ? " selected" : "") + ">" + escapeHtml(item[1]) + "</option>";
    }).join("");
  }

  function drawForm(drawCircle) {
    var times = timesOn(draft.day, draft.keep);
    var at = times.filter(function (t) { return minutesOf(t) === draft.minutes; })[0] || times[0];
    draft.minutes = minutesOf(at);
    draft.at = at;
    var reminders = REMINDERS.filter(function (item) { return at.getTime() - item[0] * 60000 > Date.now(); });
    if (!reminders.some(function (item) { return item[0] === draft.reminder; })) {
      draft.reminder = reminders.some(function (item) { return item[0] === 60; }) ? 60 : reminders[reminders.length - 1][0];
    }
    var week = "";
    for (var i = 0; i < 7; i += 1) {
      var day = dayFrom(draft.week, i);
      var on = sameDay(day, draft.day);
      week += '<button type="button" data-mp-pick="' + dateValue(day) + '" aria-pressed="' + on + '" aria-label="' + dayText(day) + '"' + (timesOn(day).length ? "" : " disabled") + ">" +
        (sameDay(day, dayFrom()) ? "Today" : day.toLocaleDateString("en-IN", { weekday: "short" })) + "<b>" + day.getDate() + (on ? circle("planned", day.getDate(), drawCircle) : "") + "</b></button>";
    }
    sheet().innerHTML = '<div class="mp-sheet"><div class="mp-sheet-head"><h3 id="mp-dialog-title" tabindex="-1" autofocus>' + (draft.id && !draft.again ? "Change plan" : "Plan a mock") + "</h3>" +
      '<button type="button" data-mp-close aria-label="Close">&times;</button></div>' +
      '<div class="mp-week">' + week + "</div>" +
      '<p class="mp-say">I&rsquo;ll take <select data-mp-field="mockId" aria-label="Mock">' + options(ctx.mocks.map(function (m) { return [m.id, m.title]; }), draft.mockId) + "</select>" +
      ' at <select data-mp-field="minutes" aria-label="Time">' + options(times.map(function (t) { return [minutesOf(t), timeText(t)]; }), draft.minutes) + "</select>.<br>" +
      'Remind me <select data-mp-field="reminder" aria-label="Reminder">' + options(reminders, draft.reminder) + "</select>.</p>" +
      '<div class="mp-more"><button type="button" class="mp-link is-quiet" data-mp-other>Another day</button>' +
      '<input type="date" tabindex="-1" aria-hidden="true" min="' + dateValue(dayFrom()) + '" value="' + dateValue(draft.day) + '">' +
      (draft.withNotes ? "" : '<button type="button" class="mp-link is-quiet" data-mp-note>Add a note</button>') + "</div>" +
      (draft.withNotes ? '<textarea rows="2" maxlength="500" aria-label="Note" placeholder="What do you want to focus on?">' + escapeHtml(draft.notes) + "</textarea>" : "") +
      '<p class="mp-error" role="alert"></p>' +
      '<button type="button" class="button button-primary mp-main" data-mp-save>' + (draft.id && !draft.again ? "Save changes" : "Save plan") + "</button></div>";
  }

  function googleLink(plan) {
    var stamp = function (date) { return date.toISOString().replace(/[-:]|\.\d{3}/g, ""); };
    var start = new Date(plan.plannedAt);
    var link = window.location.origin + "/#/instructions/" + plan.mockId;
    return "https://calendar.google.com/calendar/render?action=TEMPLATE&text=" + encodeURIComponent(nameOf(plan)) +
      "&dates=" + stamp(start) + "/" + stamp(endOf(plan)) +
      "&details=" + encodeURIComponent((plan.notes ? plan.notes + "\n\n" : "") + "Open the mock: " + link);
  }

  function endOf(plan) {
    return new Date(new Date(plan.plannedAt).getTime() + (plan.duration || 180) * 60000);
  }

  function drawSaved(plan, changed) {
    var at = new Date(plan.plannedAt);
    var remind = new Date(plan.remindAt);
    var google = ctx.googleOn();
    var row = function (when, what) { return "<li><span>" + when + "</span>" + what + "</li>"; };
    sheet().innerHTML = '<div class="mp-sheet is-saved"><div class="mp-leaf" aria-hidden="true"><span>' + at.getDate() + "</span>" + circle("planned", 0, true) + "</div>" +
      '<h3 id="mp-dialog-title">' + escapeHtml(nameOf(plan)) + (changed ? " is updated" : " is planned") + "</h3>" +
      '<p class="mp-when">' + (nearDay(at) || dayText(at)) + ", " + timeText(at) + " to " + timeText(endOf(plan)) + "</p>" +
      '<ul class="mp-next">' +
      row(timeText(remind), "Reminder email" + (sameDay(remind, at) ? "" : ", " + (nearDay(remind).toLowerCase() || dayText(remind)))) +
      row("Now", (changed ? "Updated invite" : "Calendar invite") + " on its way to your email") +
      (google ? row("Now", (changed ? "Your Google Calendar is being updated" : "Being added to your Google Calendar")) : "") + "</ul>" +
      '<button type="button" class="button button-primary mp-main" data-mp-close>Done</button>' +
      (google ? "" : '<a class="mp-link" href="' + escapeHtml(googleLink(plan)) + '" target="_blank" rel="noopener">Add to Google Calendar</a>') + "</div>";
    sheet().querySelector("[data-mp-close]").focus();
  }

  async function save() {
    var form = draft;
    var error = sheet().querySelector(".mp-error");
    var button = sheet().querySelector("[data-mp-save]");
    var mock = ctx.mocks.filter(function (item) { return item.id === form.mockId; })[0];
    var twin = ctx.events.some(function (plan) {
      return plan.id !== form.id && plan.mockId === form.mockId && new Date(plan.plannedAt).getTime() === form.at.getTime();
    });
    if (twin) {
      error.textContent = mock.title + " is already planned at this time.";
      return;
    }
    form.saving = true;
    error.textContent = "";
    button.disabled = true;
    button.textContent = "Saving…";
    try {
      var saved = await ctx.save(form.id, {
        title: mock.title,
        testId: form.mockId,
        remindAt: form.at.toISOString(),
        reminderMinutes: form.reminder,
        subjectFocus: form.subjectFocus,
        notes: form.notes.trim()
      });
      pick(form.at);
      ctx.changed(); // draws the page behind the sheet; the new plan is in ctx.events from here
      if (draft !== form) return; // closed meanwhile
      form.saving = false;
      justPlanned = saved.id;
      drawSaved(planById(saved.id) || Object.assign({ mockId: form.mockId }, saved), Boolean(form.id && !form.again));
    } catch (err) {
      form.saving = false;
      if (draft !== form) return;
      error.textContent = (err && err.message) || "Your plan could not be saved. Please try again.";
      button.disabled = false;
      button.textContent = "Try again";
    }
  }

  function onSheetClick(event) {
    if (event.target === dialog) { // the backdrop
      if (!draft || !draft.saving) dialog.close();
      return;
    }
    var button = event.target.closest("button");
    if (!button || (draft && draft.saving)) return;
    if (button.hasAttribute("data-mp-close")) dialog.close();
    else if (button.hasAttribute("data-mp-save")) save();
    else if (button.dataset.mpPick) {
      draft.day = dayFrom(button.dataset.mpPick + "T00:00");
      drawForm(true);
      dialog.querySelector('.mp-week [aria-pressed="true"]').focus();
    } else if (button.hasAttribute("data-mp-note")) {
      draft.withNotes = true;
      drawForm();
      dialog.querySelector("textarea").focus();
    } else if (button.hasAttribute("data-mp-other")) {
      var input = dialog.querySelector('input[type="date"]');
      try { input.showPicker(); } catch (_e) { input.focus(); }
    }
  }

  function onSheetChange(event) {
    var target = event.target;
    if (target.type === "date") {
      var day = target.value ? dayFrom(target.value + "T00:00") : null;
      if (!day || day < dayFrom() || !timesOn(day).length) return;
      draft.day = day;
      showWeekOf(day);
      drawForm(true);
      return;
    }
    var field = target.dataset.mpField;
    if (!field) return;
    draft[field] = field === "mockId" ? target.value : Number(target.value);
    drawForm();
    dialog.querySelector('[data-mp-field="' + field + '"]').focus();
  }

  // ---- Taps on the page ----
  document.addEventListener("click", function (event) {
    var button = event.target.closest ? event.target.closest("[data-mock-planner] button") : null;
    if (!button || !ctx) return;
    var data = button.dataset;
    if (data.mpDay) { pick(data.mpDay + "T00:00"); draw(); }
    else if ("mpUnfold" in data) { wholeMonth = !wholeMonth; draw(); root().querySelector("[data-mp-unfold]").focus({ preventScroll: true }); }
    else if (data.mpMonth) { wholeMonth = true; month = new Date(month.getFullYear(), month.getMonth() + Number(data.mpMonth), 1); turned = true; draw(); }
    else if (data.mpStart) ctx.start(data.mpStart);
    else if (data.mpResult) ctx.result(data.mpResult);
    else if (data.mpChange) { var plan = planById(data.mpChange); if (plan) openForm(plan, "", plan.plannedAt); }
    else if (data.mpAsk) { asking = data.mpAsk; draw(); root().querySelector("[data-mp-delete]").focus(); }
    else if (data.mpDelete) {
      button.disabled = true;
      button.textContent = "Deleting…";
      ctx.remove(data.mpDelete).then(function () { asking = ""; ctx.changed(); }).catch(function (err) {
        asking = "";
        draw();
        ctx.failed((err && err.message) || "The plan could not be deleted. Please try again.");
      });
    }
    else if (button.hasAttribute("data-mp-keep")) { asking = ""; draw(); }
    else if (button.hasAttribute("data-mp-new")) openForm(null, "", picked);
  });

  window.AceIIIT.planner = {
    html: function () { return '<div class="mp" data-mock-planner></div>'; },
    /** Fills the planner on the page. `next` holds the plans, the mocks and what the buttons do. */
    show: function (next) {
      if (!ctx || ctx.userId !== next.userId) picked = month = null;
      ctx = next;
      if (!picked) pick();
      draw();
    },
    /** From a mock's own row: change its plan, or plan it for today. */
    planMock: function (mockId, planId) {
      var plan = planId ? planById(planId) : null;
      openForm(plan, mockId, plan ? plan.plannedAt : null);
    },
    /** The pencil mark of a planned or completed mock, for use beside its name. */
    mark: function (kind, seed, draw) { return circle(kind, seed || 0, draw); },
    showDay: function (day) { pick(day); draw(); },
    /** "Sat 2 Jan, 6:00 pm", or "Today, 6:00 pm". */
    whenText: function (value) {
      var date = new Date(value);
      return (nearDay(date) || date.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })) + ", " + timeText(date);
    }
  };
})();
