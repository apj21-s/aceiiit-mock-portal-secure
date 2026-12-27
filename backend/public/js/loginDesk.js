(function () {
  // The sign-in screen's warm-up desk: one short question on an exam sheet, timed against the
  // SUPR pace, with Ace (the mentor's character) looking over the top. Ace also reacts to the
  // form: the eyes follow the caret, and the shades drop on while a password is typed.
  // Nothing here talks to the server, and no answer or typed text is stored or sent.
  window.AceIIIT = window.AceIIIT || {};

  var LETTERS = ["A", "B", "C", "D"];
  var PACE_SECONDS = 90; // a full paper's SUPR section: 60 minutes for 40 questions
  var HINT = "In a full mock, SUPR gives you about " + PACE_SECONDS + " seconds a question.";

  function ticks() {
    var out = "";
    for (var i = 0; i < 12; i += 1) {
      out += '<path d="M100 20v' + (i % 3 ? 7 : 13) + '" transform="rotate(' + i * 30 + ' 100 100)"/>';
    }
    return out;
  }

  function clockFigure() {
    return '<circle class="ld-line" cx="100" cy="100" r="86"/>' +
      '<g class="ld-line is-thin">' + ticks() + '</g>' +
      // The gap between the hands: 90 to 97.5 degrees, measured clockwise from 12.
      '<path class="ld-mark-fill ld-reveal" d="M100 100L172 100A72 72 0 0 1 171.4 109.4Z"/>' +
      '<g class="ld-hour"><path class="ld-line is-thick" d="M100 100V52"/></g>' +
      '<g class="ld-minute"><path class="ld-line" d="M100 100V32"/></g>' +
      '<circle class="ld-dot" cx="100" cy="100" r="5"/>' +
      '<text class="ld-label ld-reveal" x="128" y="134">7.5°</text>';
  }

  function gridFigure() {
    var twos = "";
    [[20, 20], [73.3, 20], [20, 73.3], [73.3, 73.3]].forEach(function (at, i) {
      twos += '<rect class="ld-mark-line ld-step" style="--n:' + i + '" x="' + at[0] + '" y="' + at[1] + '" width="106.7" height="106.7"/>';
    });
    return '<path class="ld-line" d="M20 20h160v160H20zM73.3 20v160M126.7 20v160M20 73.3h160M20 126.7h160"/>' +
      twos + '<rect class="ld-mark-line ld-reveal is-last" x="20" y="20" width="160" height="160"/>';
  }

  function handshakeFigure() {
    var points = [];
    var lines = "";
    var dots = "";
    for (var i = 0; i < 6; i += 1) {
      var a = (i * 60 - 90) * Math.PI / 180;
      points.push([(100 + 78 * Math.cos(a)).toFixed(1), (100 + 78 * Math.sin(a)).toFixed(1)]);
    }
    var n = 0;
    for (var p = 0; p < 6; p += 1) {
      for (var q = p + 1; q < 6; q += 1) {
        lines += '<path class="ld-mark-line is-thin ld-draw" pathLength="1" style="--n:' + n + '" d="M' + points[p].join(" ") + "L" + points[q].join(" ") + '"/>';
        n += 1;
      }
    }
    points.forEach(function (pt) { dots += '<circle class="ld-person" cx="' + pt[0] + '" cy="' + pt[1] + '" r="13"/>'; });
    return lines + dots;
  }

  function coinFigure() {
    var before = "";
    [[52, 128], [100, 72], [148, 128]].forEach(function (at) {
      before += '<g transform="translate(' + at.join(" ") + ')"><circle class="ld-coin" r="34"/><circle class="ld-coin-rim" r="27"/>' +
        '<path class="ld-coin-rim" d="M-9 -12h18M-9 -5h18M-9 -12c13 0 13 13 0 13l11 13"/></g>';
    });
    var after = "";
    for (var i = 0; i < 8; i += 1) {
      var x0 = i % 2 ? 122 : 22;
      var y = 34 + Math.floor(i / 2) * 44;
      for (var c = 0; c < 3; c += 1) {
        after += '<circle class="' + ((i >> (2 - c)) & 1 ? "ld-tail" : "ld-head") + '" cx="' + (x0 + 9 + c * 23) + '" cy="' + y + '" r="8.5"/>';
      }
    }
    // The last outcome is tails three times: the only one without a head.
    return '<g class="ld-before">' + before + '</g><g class="ld-reveal">' + after + '<path class="ld-mark-line" d="M116 166h72"/></g>';
  }

  var QUESTIONS = [
    { ask: "What is the angle between the hands of a clock at 3:15?", options: ["0°", "7.5°", "15°", "22.5°"], answer: 1, why: "In 15 minutes the hour hand moves 7.5° past the 3.", figure: clockFigure },
    { ask: "How many squares of any size are in this grid?", options: ["9", "10", "13", "14"], answer: 3, why: "9 small ones, 4 that are 2 by 2, and the outer one.", figure: gridFigure },
    { ask: "Six friends each shake hands once with everyone else. How many handshakes?", options: ["12", "15", "30", "36"], answer: 1, why: "6 people times 5 hands counts every handshake twice.", figure: handshakeFigure },
    { ask: "Three fair coins are tossed. What is the chance of at least one head?", options: ["1/2", "3/4", "7/8", "1/8"], answer: 2, why: "Only 1 of the 8 outcomes has no head.", figure: coinFigure }
  ];

  // What Ace says, and the faces that go with it (FACES in js/ace3d.js). An entry is two short lines,
  // then the face for the first line and the one for the punchline, which comes a beat later; with
  // one face, both lines come at once. The bubble has room for about 21 letters a line, and for 14
  // when the countdown stands beside them. Teasing is about reels and the clock, never about
  // marks, ranks or failing.
  var SAYS = {
    night: ["Still awake?", "One mock, then sleep.", "shock", "sleepy"],
    morning: ["Good morning!", "Brain still fresh?", "cheer", "wink"],
    afternoon: ["Good afternoon!", "One quick mock?", "cheer", "puppy"],
    evening: ["Good evening!", "One mock tonight?", "cheer", "puppy"],
    motto: ["Build speed.", "Build accuracy.", "dare", "proud"],
    tease: [
      ["Just staring?", "I charge for that.", "suspicious", "smug"],
      ["Reels can wait.", "Can you, though?", "proud", "suspicious"],
      ["Tomorrow, you said.", "Yesterday.", "suspicious", "bored"],
      ["I'd help you.", "This is funnier.", "sweet", "laugh"],
      ["I have no fingers.", "Still faster.", "sad", "smug"],
      ["Your crush is busy.", "The mock isn't.", "sad", "wink"],
      ["I'm off duty.", "No negative marking.", "sleepy", "cheeky"],
      ["My cap is tiny.", "My brain isn't.", "shy", "smug"],
      ["Five more minutes?", "Heard that before.", "puppy", "bored"],
      ["Phone at 2%?", "Excuses at 100.", "shock", "bored"]
    ],
    teaseQuestion: [ // only where the question is beside the form
      ["It's only four taps.", "You're on zero.", "sweet", "suspicious"],
      ["This one's easy.", "Allegedly.", "cheer", "cheeky"]
    ],
    teasePhone: [ // only on phones, where signing in is all there is
      ["It's only one button.", "You're on zero.", "sweet", "suspicious"],
      ["On your phone again?", "Shocking.", "suspicious", "bored"],
      ["Opened by mistake?", "Too late now.", "suspicious", "smug"],
      ["Insta misses you.", "Let it cry.", "sad", "laugh"],
      ["Battery's fine.", "So no excuses.", "cheer", "smug"]
    ],
    invite: ["Bet you can't.", "Pick a bubble below.", "smug", "dare"],
    nudge: ["Your mock is waiting.", "Don't ghost it.", "puppy", "smug"], // instead of the invitation, on phones
    counting: [[60, "One bubble.", "sweet"], [40, "Tick tock.", "suspicious"], [25, "I'm aging.", "bored"], [10, "Any day now.", "pout"], [0, "Pick one!", "shock"]],
    over: ["Time's up!", "I grew a beard.", "shock", "sleepy"],
    right: [["Nailed it!", "cheer"], ["Show-off.", "smug"], ["Lucky? Again.", "suspicious"]],
    fast: ["Whoa, fast!", "Did you even read?", "cheer", "suspicious"],
    wrong: [["So confident.", "So wrong.", "smug", "laugh"], ["Bold choice.", "Wrong, but bold.", "shock", "cheeky"], ["My cap saw that.", "It's laughing.", "shock", "laugh"]],
    poke: [["Hehe!", "That tickles.", "laugh", "shy"], ["Again?", "Poke Log in.", "suspicious", "bored"], ["Personal space!", "Ever heard of it?", "shock", "pout"], ["I'm telling", "the invigilator.", "pout", "smug"]],
    email: ["Take your time.", "I can wait.", "sweet"],
    shades: ["Not looking.", "Promise.", "cool"],
    shut: ["Eyes shut.", "Promise.", "proud"],
    refused: ["Hmm.", "That didn't work.", "suspicious", "sad"]
  };
  var BEAT_MS = 850; // between the first line and the punchline

  function shuffled(list) {
    return list.map(function (item) { return [Math.random(), item]; }).sort(function (a, b) { return a[0] - b[0]; }).map(function (pair) { return pair[1]; });
  }

  // Off duty: a hello for the time of day, the motto, a few teases, then the invitation.
  function smallTalk(withQuestion) {
    var hour = new Date().getHours();
    var hello = hour < 5 || hour > 22 ? SAYS.night : hour < 12 ? SAYS.morning : hour < 17 ? SAYS.afternoon : SAYS.evening;
    return [hello, SAYS.motto].concat(shuffled(SAYS.tease.concat(withQuestion ? SAYS.teaseQuestion : SAYS.teasePhone)).slice(0, 6), [withQuestion ? SAYS.invite : SAYS.nudge]);
  }

  function sheetBody(index) {
    var item = QUESTIONS[index];
    return '<div class="ld-sheet-main">' +
      '<p class="ld-ask" id="ld-ask">' + item.ask + '</p>' +
      '<div class="ld-options" role="group" aria-labelledby="ld-ask">' +
      item.options.map(function (text, i) {
        return '<button type="button" class="ld-option" data-ld-option="' + i + '">' +
          '<span class="ld-bubble" aria-hidden="true">' + LETTERS[i] +
          '<svg viewBox="0 0 24 24" focusable="false"><path pathLength="1" d="M5 9.5L15 4.6 4.6 14.2 19 6.4 6.2 18.2 20 11.4 10 20 19.2 16"/></svg></span>' +
          '<span>' + text + '</span></button>';
      }).join("") +
      '</div>' +
      '<svg class="ld-figure" viewBox="0 0 200 200" aria-hidden="true" focusable="false">' + item.figure() + '</svg>' +
      '</div>';
  }

  function aceHtml(extra) {
    return '<span class="login-ace ' + extra + '" aria-hidden="true"><canvas class="login-ace-3d"></canvas></span>';
  }

  /** Ace on the form's card, with its speech bubble: on phones, where there is no question. */
  function cardAceHtml() {
    return '<div class="ld-live is-card" aria-hidden="true"><span class="ld-words"></span></div>' + aceHtml("is-card");
  }

  function deskHtml() {
    var first = new Date().getDate() % QUESTIONS.length; // a different one each day
    return '<section class="login-desk" aria-label="Warm-up question">' +
      '<div class="login-desk-inner">' +
      // Ace's speech bubble. Screen readers get one plain heading, not every change of line.
      '<h2 class="ld-live"><span class="sr-only">Warm-up question from Ace</span>' +
      '<span class="ld-num" aria-hidden="true"></span><span class="ld-words" aria-hidden="true"></span></h2>' +
      '<div class="ld-stage">' +
      '<div class="ld-tilt">' + aceHtml("is-desk") + '</div>' +
      '<div class="ld-under is-far" aria-hidden="true"></div><div class="ld-under" aria-hidden="true"></div>' +
      '<div class="ld-sheet" data-ld-index="' + first + '">' +
      '<div class="ld-sheet-head"><span>Warm-up question</span><span class="ld-count"></span></div>' +
      '<div class="ld-pace" aria-hidden="true"><i></i></div>' +
      '<div class="ld-body">' + sheetBody(first) + '</div>' +
      '<div class="ld-sheet-foot"><p class="ld-result" role="status">' + HINT + '</p>' +
      '<button type="button" class="ld-next" hidden>Next question</button></div>' +
      '</div></div></div></section>';
  }

  /** Wires the desk and Ace up. root is the whole sign-in view; it owns every listener. */
  function mount(root) {
    if (!root) return null;
    var sheet = root.querySelector(".ld-sheet");
    var formSide = root.querySelector(".login-form-side");
    if (!sheet || !formSide) return null;

    var reduced = Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    var number = root.querySelector(".ld-num");
    var words = Array.prototype.slice.call(root.querySelectorAll(".ld-words")); // desk and card
    var count = sheet.querySelector(".ld-count");
    var pace = sheet.querySelector(".ld-pace i");
    var body = sheet.querySelector(".ld-body");
    var result = sheet.querySelector(".ld-result");
    var next = sheet.querySelector(".ld-next");
    var elapsed = 0;
    var answered = false;
    var wasRight = false;
    var asked = 1;
    var turning = false;
    var onScreen = true;
    var frame = 0;
    var timer = 0;
    var observer = null;
    var touch = Boolean(window.matchMedia && window.matchMedia("(hover: none) and (pointer: coarse)").matches);
    var lines = smallTalk(sheet.offsetWidth > 0);
    var line = 0;
    var quiet = 0; // seconds since Ace last had something to say
    var doing = false; // somebody is at the question, so its clock runs
    var away = 0;
    var pokes = 0;
    var asideTimer = 0;
    var beatTimer = 0;
    var worn = "sweet";
    var said = "";
    var aside = null; // one line that goes before the others for a moment

    // ---- Ace ------------------------------------------------------------------------------
    // Two places (the desk; the card on phones), of which usually one is showing. Each is drawn
    // in 3D when it first shows; where the device can't, a picture of the same Ace stands in.
    var aces = Array.prototype.map.call(root.querySelectorAll(".login-ace"), function (el) { return { el: el, model: null, made: false }; });
    function makeAces() {
      if (!root.isConnected) { window.removeEventListener("resize", makeAces); return; }
      aces.forEach(function (ace) {
        if (ace.made || !ace.el.offsetWidth) return;
        ace.made = true;
        ace.model = window.AceIIIT.ace3d.create(ace.el.querySelector("canvas"), {
          reduced: reduced,
          onReady: function () { ace.el.classList.add("is-3d"); },
          onFail: function () { ace.model = null; ace.el.classList.remove("is-3d"); ace.el.classList.add("is-still"); face(worn); }
        });
        if (ace.model) { ace.model.mood(root.dataset.ace); ace.model.face(worn); }
      });
    }
    makeAces();
    window.addEventListener("resize", makeAces);

    function tellAce(what, value) {
      aces.forEach(function (ace) { if (ace.model) ace.model[what](value); });
    }

    function look(x, y) {
      if (frame) return;
      frame = window.requestAnimationFrame(function () {
        frame = 0;
        aces.forEach(function (ace) {
          var r = ace.el.getBoundingClientRect();
          if (!r.width) return;
          var dx = x - (r.left + r.width / 2);
          var dy = y - (r.top + r.height * 0.7);
          var dist = Math.sqrt(dx * dx + dy * dy) || 1;
          var reach = Math.min(1, dist / 260) / dist;
          if (ace.model) ace.model.look(dx * reach, dy * reach);
        });
      });
    }

    var ruler = document.createElement("canvas").getContext("2d");
    function lookAtCaret(input) {
      var r = input.getBoundingClientRect();
      var width = 0;
      // Only the plain email or name text is measured; a password never is.
      if (ruler && !input.closest(".aceiiit-password-wrap")) {
        ruler.font = window.getComputedStyle(input).font;
        width = ruler.measureText(input.value).width;
      }
      look(r.left + Math.min(16 + width, r.width - 16), r.top + r.height / 2);
    }

    // Typing a password: shades on. Password shown as plain text: eyes shut.
    function refreshMood() {
      var el = document.activeElement;
      var wrap = el && el.closest ? el.closest(".aceiiit-password-wrap") : null;
      var input = wrap && root.contains(wrap) ? wrap.querySelector("input") : null;
      root.dataset.ace = !input ? "idle" : input.type === "password" ? "shades" : "shut";
      tellAce("mood", root.dataset.ace);
      headline();
    }

    // Paper bits from behind the cap: a few squares turning in 3D as they fall.
    function confetti() {
      var box = root.querySelector(".login-ace.is-desk");
      if (reduced || !box || !box.animate) return;
      var colours = ["#e8bd3d", "#fff3dc", "#d9534a", "#6fb38a"];
      for (var i = 0; i < 26; i += 1) {
        var bit = document.createElement("i");
        bit.className = "login-bit";
        bit.style.background = colours[i % colours.length];
        box.appendChild(bit);
        var side = (Math.random() - 0.5) * 340;
        var rise = -60 - Math.random() * 120;
        var spin = "rotate3d(" + Math.random().toFixed(2) + "," + Math.random().toFixed(2) + ",0.4,";
        bit.animate([
          { transform: "translate(0,0) " + spin + "0deg)", opacity: 1 },
          { transform: "translate(" + (side * 0.7).toFixed(0) + "px," + rise.toFixed(0) + "px) " + spin + "400deg)", opacity: 1, offset: 0.35, easing: "cubic-bezier(0.4, 0, 0.8, 0.6)" },
          { transform: "translate(" + side.toFixed(0) + "px," + (rise + 260).toFixed(0) + "px) " + spin + "1100deg)", opacity: 0 }
        ], { duration: 1500 + Math.random() * 700, delay: 420, easing: "cubic-bezier(0.1, 0.8, 0.3, 1)", fill: "both" }).onfinish = bit.remove.bind(bit);
      }
    }

    // ---- What Ace says ------------------------------------------------------------------------
    // Off duty Ace chats. The countdown shows only while somebody is doing the question.
    function headline() {
      var left = Math.max(0, PACE_SECONDS - elapsed);
      if (aside) return say(null, aside);
      if (typing()) return say(null, SAYS[root.dataset.ace] || SAYS.email);
      if (answered && quiet < 8) {
        if (!wasRight) return say(null, SAYS.wrong[asked % SAYS.wrong.length]);
        var praise = SAYS.right[asked % SAYS.right.length];
        return elapsed > 1 ? say(elapsed, ["seconds flat.", praise[0], praise[1]]) : say(null, SAYS.fast);
      }
      if (doing && !answered) {
        if (!left) return say(null, SAYS.over);
        var step = SAYS.counting.find(function (one) { return left > one[0]; });
        return say(left, [left === 1 ? "second." : "seconds.", step[1], step[2]]);
      }
      return say(null, lines[line]);
    }

    function mention(pair) {
      aside = pair;
      headline();
      window.clearTimeout(asideTimer);
      asideTimer = window.setTimeout(function () { aside = null; if (root.isConnected) headline(); }, 2600);
    }

    function say(value, pair) {
      var first = pair[0];
      var second = pair[1];
      var digits = value === null ? [] : String(value).split("");
      number.hidden = value === null;
      while (number.children.length > digits.length) number.firstElementChild.remove();
      while (number.children.length < digits.length) number.insertBefore(document.createElement("span"), number.firstChild);
      digits.forEach(function (digit, i) {
        var el = number.children[i];
        if (el.textContent === digit) return; // only the digits that change move
        var fresh = !el.textContent;
        el.textContent = digit;
        if (reduced || fresh || !el.animate) return;
        el.animate([{ transform: "translateY(-38%) rotateX(80deg)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 300, easing: "cubic-bezier(0.2, 1.3, 0.4, 1)" });
      });
      if (said === first + second) return;
      said = first + second;
      words.forEach(function (box) { box.innerHTML = "<span>" + first + "</span><span>" + second + "</span>"; });
      quiet = 0;
      var beat = pair[3] && !reduced ? BEAT_MS : 0;
      window.clearTimeout(beatTimer);
      face(beat || !pair[3] ? pair[2] : pair[3]);
      tellAce("talk");
      if (beat) beatTimer = window.setTimeout(function () { face(pair[3]); tellAce("talk"); }, beat);
      if (reduced || !root.animate) return;
      words.forEach(function (box) {
        Array.prototype.forEach.call(box.children, function (line, i) {
          line.animate([{ transform: "translateY(60%) rotate(3deg)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 380, delay: i * (beat || 70), easing: "cubic-bezier(0.2, 1.2, 0.4, 1)", fill: "backwards" });
        });
      });
    }

    function face(name) {
      worn = name;
      tellAce("face", name);
      // Where Ace is a picture, it changes once the new one has loaded.
      aces.forEach(function (ace) {
        if (ace.model || !ace.made) return;
        ace.face = name;
        var picture = new Image();
        picture.onload = function () { if (ace.face === name) ace.el.style.backgroundImage = 'url("' + picture.src + '")'; };
        picture.src = "assets/ace/" + name + ".webp";
      });
    }

    function typing() {
      return formSide.contains(document.activeElement) && document.activeElement.tagName === "INPUT";
    }

    root.addEventListener("pointermove", function (event) {
      if ((event.pointerType && event.pointerType !== "mouse") || typing()) return;
      look(event.clientX, event.clientY);
    }, { passive: true });
    formSide.addEventListener("focusin", function (event) {
      refreshMood();
      if (event.target.tagName === "INPUT") lookAtCaret(event.target);
    });
    formSide.addEventListener("focusout", function () { window.setTimeout(refreshMood, 0); });
    formSide.addEventListener("input", function (event) {
      if (event.target.tagName === "INPUT") lookAtCaret(event.target);
    });
    // Show / Hide changes the field's type in its own click handler; read it afterwards.
    formSide.addEventListener("click", function () { window.setTimeout(refreshMood, 0); });

    // ---- The clock --------------------------------------------------------------------------
    // It counts only while somebody is at the question: pointer or focus on the sheet, or, on a
    // touch screen, the sheet in view. Otherwise Ace goes through the small talk once.
    function tick() {
      if (!sheet.isConnected) {
        window.clearInterval(timer);
        if (observer) observer.disconnect();
        return;
      }
      if (turning || document.hidden) return;
      if (away && !(away -= 1)) doing = false;
      if (touch || !sheet.offsetWidth) doing = onScreen && sheet.offsetWidth > 0;
      if (doing && !answered && !typing()) {
        elapsed += 1;
        pace.style.transform = "scaleX(" + Math.min(1, elapsed / PACE_SECONDS) + ")";
        sheet.classList.toggle("is-over", elapsed > PACE_SECONDS);
      } else {
        quiet += 1;
        if (quiet > 4 && !typing() && !reduced && !(answered && quiet < 8) && line < lines.length - 1) line += 1;
      }
      headline();
    }
    function begin() { away = 0; if (!doing) { doing = true; headline(); } }
    sheet.addEventListener("pointerenter", function (event) { if (event.pointerType === "mouse") begin(); });
    sheet.addEventListener("pointerleave", function () { away = 4; });
    sheet.addEventListener("focusin", begin);
    sheet.addEventListener("focusout", function () { away = 4; });
    timer = window.setInterval(tick, 1000);
    if ("IntersectionObserver" in window) {
      observer = new IntersectionObserver(function (entries) {
        onScreen = entries[entries.length - 1].isIntersecting;
      }, { threshold: 0.6 });
      observer.observe(sheet);
    }

    // ---- Answering ----------------------------------------------------------------------------
    function answer(button) {
      if (answered || turning) return;
      var item = QUESTIONS[Number(sheet.dataset.ldIndex)];
      var picked = Number(button.dataset.ldOption);
      var right = picked === item.answer;
      answered = true;
      wasRight = right;
      sheet.querySelectorAll(".ld-option").forEach(function (option, i) {
        option.setAttribute("aria-disabled", "true");
        if (i === picked) option.classList.add("is-picked");
        if (i === item.answer) option.classList.add("is-right");
        else if (i === picked) option.classList.add("is-wrong");
      });
      sheet.classList.add("is-answered");
      quiet = 0;
      result.innerHTML = (right
        ? "<b>Right" + (elapsed > 1 ? ", in " + elapsed + " seconds" : "") + ".</b> "
        : "<b>It's " + LETTERS[item.answer] + ", " + item.options[item.answer] + ".</b> ") + item.why;
      next.hidden = false;
      headline();
      if (right) {
        tellAce("toss");
        confetti();
      }
    }

    function showQuestion(index) {
      elapsed = 0;
      answered = false;
      sheet.dataset.ldIndex = String(index);
      sheet.classList.remove("is-answered", "is-over");
      count.textContent = asked + " of " + QUESTIONS.length;
      headline();
      pace.style.transform = "scaleX(0)";
      body.innerHTML = sheetBody(index);
      result.textContent = HINT;
      next.hidden = true;
    }

    // The finished sheet slides off the pile; the one underneath becomes the question.
    function turnSheet() {
      if (turning) return;
      var index = (Number(sheet.dataset.ldIndex) + 1) % QUESTIONS.length;
      function arrive() {
        turning = false;
        asked = asked % QUESTIONS.length + 1;
        showQuestion(index);
        var first = sheet.querySelector(".ld-option");
        if (first) first.focus({ preventScroll: true });
      }
      if (reduced || !sheet.animate) { arrive(); return; }
      turning = true;
      var rest = window.getComputedStyle(sheet).transform;
      var leaving = sheet.animate(
        [{ transform: rest, opacity: 1 }, { transform: "translate(46%, 26px) rotate(9deg)", opacity: 0 }],
        { duration: 300, easing: "cubic-bezier(0.5, 0, 0.75, 0)" }
      );
      leaving.onfinish = function () {
        if (!sheet.isConnected) return;
        arrive();
        sheet.animate(
          [{ transform: "translate(5px, 7px) rotate(1.4deg)" }, { transform: rest }],
          { duration: 320, easing: "cubic-bezier(0.23, 1, 0.32, 1)" }
        );
      };
    }

    // Ace can be poked. The drawing lets clicks through to what is under it, so measure instead.
    root.addEventListener("click", function (event) {
      if (event.target.closest("button, input, a")) return;
      aces.forEach(function (ace) {
        var r = ace.el.getBoundingClientRect();
        var radius = r.width / 3.6;
        if (!r.width || Math.hypot(event.clientX - (r.left + r.width / 2), event.clientY - (r.bottom - radius * 1.5)) > radius * 1.1) return;
        if (ace.model) ace.model.poke();
        mention(SAYS.poke[pokes % SAYS.poke.length]);
        pokes += 1;
      });
    });

    sheet.addEventListener("click", function (event) {
      var option = event.target.closest(".ld-option");
      if (option) answer(option);
      else if (event.target.closest(".ld-next")) turnSheet();
    });

    count.textContent = "1 of " + QUESTIONS.length;
    headline();

    return {
      /** A failed sign-in: Ace frowns and shakes its head. */
      refuse: function () { tellAce("refuse"); mention(SAYS.refused); }
    };
  }

  window.AceIIIT.loginDesk = { SAYS: SAYS, cardAceHtml: cardAceHtml, deskHtml: deskHtml, mount: mount };
})();
