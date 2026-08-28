/**
 * app.js
 *
 * Wiring. Listens for files and clicks, keeps the store and the screen in step,
 * and owns the import review conversation.
 */
(function (NWF) {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var store = NWF.store;
  var state = store.state;

  var LOADER_MINIMUM_MS = 1100;
  var WINDOW_PRESETS = { all: Infinity, ten: 120, five: 60, three: 36 };

  var pending = null;      // the workbook being reviewed
  var chartContext = null;
  var cursor = -1;
  var settleTimer = null;

  /* ================= small helpers ================= */

  function announce(message, actionLabel, onAction) {
    var toast = document.createElement("div");
    toast.className = "toast";
    toast.innerHTML = "<span>" + message + "</span>";

    if (actionLabel) {
      var button = document.createElement("button");
      button.type = "button";
      button.textContent = actionLabel;
      button.addEventListener("click", function () {
        onAction();
        toast.remove();
      });
      toast.appendChild(button);
    }

    $("toastRail").appendChild(toast);
    window.setTimeout(function () { toast.remove(); }, actionLabel ? 9000 : 4200);
  }

  function showLoader(detail) {
    $("loaderDetail").textContent = detail || "Reading your spreadsheet";
    $("loaderOverlay").hidden = false;
  }

  function hideLoader() {
    $("loaderOverlay").hidden = true;
  }

  function afterAtLeast(startedAt, task) {
    var waited = Date.now() - startedAt;
    window.setTimeout(task, Math.max(0, LOADER_MINIMUM_MS - waited));
  }

  function pressGroup(selector, matches) {
    document.querySelectorAll(selector).forEach(function (button) {
      button.setAttribute("aria-pressed", String(matches(button)));
    });
  }

  /* ================= import ================= */

  function handleFiles(fileList) {
    if (!fileList || !fileList.length) return;
    var file = fileList[0];
    var startedAt = Date.now();

    showLoader("Reading " + file.name);

    NWF.workbook.readFile(file)
      .then(function (book) {
        afterAtLeast(startedAt, function () {
          hideLoader();

          // A text file whose columns did not survive gets the loose reader too.
          if (book.rawText) {
            var best = buildGridFrom(book.rawText);
            var asRead = NWF.ingest.inspect(book.sheets[0], {});
            if (best.understood > (asRead.ok ? asRead.rows.length : 0)) {
              book = { name: book.name, sheets: [{ name: book.name, grid: best.grid }] };
            }
          }

          pending = { book: book, sheetIndex: pickBestSheet(book), overrides: {} };
          closeImport();
          openReview();
        });
      })
      .catch(function (error) {
        afterAtLeast(startedAt, function () {
          hideLoader();
          pending = { book: null, error: error };
          openFailure(error.message || "That file could not be read.");
        });
      });
  }

  /**
   * Is this worth trying to read? Deliberately generous: two lines that each
   * hold a number is enough to have a go, and the reader decides the rest.
   */
  function looksTabular(text) {
    if (!text) return false;
    var lines = text.replace(/\r/g, "").split("\n").filter(function (line) { return line.trim(); });
    if (lines.length < 2) return false;
    var withDigits = lines.filter(function (line) { return /\d/.test(line); }).length;
    return withDigits >= 2;
  }

  /**
   * Reads pasted text two ways and keeps whichever understood more months: as
   * proper columns, and as ordinary typed lines. Someone hand typing
   * "October 2025  $100k" should get the same result as someone copying cells.
   */
  function buildGridFrom(text) {
    var attempts = [];

    try {
      var columns = NWF.workbook.parseDelimited(text, NWF.workbook.sniffDelimiter(text));
      var asColumns = NWF.ingest.inspect({ grid: columns }, {});
      attempts.push({ grid: columns, understood: asColumns.ok ? asColumns.rows.length : 0, missed: [] });
    } catch (error) {
      // A malformed table is not fatal; the loose reader may still cope.
    }

    var loose = NWF.ingest.looseGrid(text);
    if (loose.understood) attempts.push({ grid: loose.grid, understood: loose.understood, missed: loose.missed });

    attempts.sort(function (a, b) { return b.understood - a.understood; });
    var best = attempts[0] || { grid: null, understood: 0, missed: [] };

    // When we fall short, the loose reader knows which lines defeated it, and
    // naming them is the whole difference between an error and an explanation.
    if (best.understood < 3) best.missed = loose.missed;
    return best;
  }

  function readPastedText(text, label) {
    var startedAt = Date.now();
    showLoader("Reading what you pasted");

    window.setTimeout(function () {
      var attempt = buildGridFrom(text);

      afterAtLeast(startedAt, function () {
        hideLoader();

        if (!attempt.grid || attempt.understood < 3) {
          explainPasteFailure(text, attempt);
          return;
        }

        pending = {
          book: { name: label || "Pasted numbers", sheets: [{ name: "Pasted", grid: attempt.grid }] },
          sheetIndex: 0,
          overrides: {}
        };
        closeImport();
        openReview();
      });
    }, 20);
  }

  /** Says exactly which lines did not work and what a working line looks like. */
  function explainPasteFailure(text, attempt) {
    var lines = String(text).replace(/\r/g, "").split("\n").filter(function (line) { return line.trim(); });
    var examples = (attempt.missed || []).slice(0, 4);

    var body = "<p>We read " + lines.length + (lines.length === 1 ? " line" : " lines") +
      " but only understood " + attempt.understood +
      (attempt.understood === 1 ? " month" : " months") + ". We need at least three.</p>";

    if (examples.length) {
      body += "<p>These lines did not have both a month and an amount we could read:</p><p>" +
        examples.map(function (item) {
          return "Line " + item.line + ": <code>" + escapeHtml(item.text) + "</code>";
        }).join("<br>") + "</p>";
    }

    body += "<p>Each line needs a month and a number, in any of these shapes:</p>" +
      "<p><code>October 2025  $100k</code><br><code>2025-10, 100000</code><br>" +
      "<code>Oct-25&#9;$100,000.00</code></p>" +
      "<p>Spelling does not have to be perfect. Currency signs, commas and brackets for negatives are all fine.</p>";

    $("reviewSubtitle").textContent = "";
    $("reviewCount").textContent = "";
    $("confirmImport").disabled = true;
    $("reviewBody").innerHTML = '<div class="issue stop"><div><h4>We could not turn that into months</h4>' + body + "</div></div>";
    if (!$("reviewDialog").open) $("reviewDialog").showModal();
  }

  function pickBestSheet(book) {
    var best = 0;
    var bestScore = -1;

    book.sheets.forEach(function (sheet, index) {
      var result = NWF.ingest.inspect(sheet, {});
      var score = result.ok ? result.rows.length : -1;
      if (/net.?worth|summary|balance|history/i.test(sheet.name)) score += 5;
      if (score > bestScore) { bestScore = score; best = index; }
    });

    return best;
  }

  function currentInspection() {
    var sheet = pending.book.sheets[pending.sheetIndex];
    return NWF.ingest.inspect(sheet, pending.overrides);
  }

  function openImport() {
    $("pasteBox").value = "";
    updatePasteStatus("");
    if (!$("importDialog").open) $("importDialog").showModal();
  }

  function closeImport() {
    if ($("importDialog").open) $("importDialog").close();
  }

  /** Counts what we can already read, so nobody has to guess before pressing. */
  function updatePasteStatus(text) {
    var status = $("pasteStatus");
    var button = $("readPaste");
    var trimmed = String(text || "").trim();

    button.disabled = !trimmed;

    if (!trimmed) {
      status.textContent = "";
      status.className = "hint";
      return;
    }

    var attempt = buildGridFrom(trimmed);
    var months = attempt.understood;

    if (months >= 3) {
      status.textContent = "Looking good. We can read " + months + " months so far.";
      status.className = "hint good";
    } else if (months > 0) {
      status.textContent = "We can read " + months + (months === 1 ? " month" : " months") +
        " so far. Three is the minimum.";
      status.className = "hint";
    } else {
      status.textContent = "No months recognized yet. Each line needs a month and an amount, " +
        "for example: October 2025  $100k";
      status.className = "hint";
    }
  }

  function openFailure(message) {
    $("reviewSubtitle").textContent = "";
    $("reviewCount").textContent = "";
    $("confirmImport").disabled = true;
    $("reviewBody").innerHTML =
      '<div class="issue stop"><div><h4>We could not read that file</h4><p>' + message + "</p>" +
      "<p>Most files work once they have one column of months and one column of net worth, with a header row above them.</p></div></div>";
    $("reviewDialog").showModal();
  }

  var ISSUE_COPY = {
    empty: function () {
      return { tone: "stop", title: "That sheet is empty", body: "There were no filled cells to read. Try another sheet or another file." };
    },
    "no-columns": function () {
      return { tone: "stop", title: "We could not find the two columns we need", body: "Pick them yourself below. We need one column of months and one of net worth." };
    },
    "nothing-parsed": function (issue) {
      return {
        tone: "stop",
        title: "None of the rows made sense",
        body: "We read the columns but could not turn a single row into a month and an amount." +
          (issue.rejected.length ? " For example, row " + issue.rejected[0].line + " reads <code>" +
            escapeHtml(issue.rejected[0].date) + "</code> and <code>" + escapeHtml(issue.rejected[0].value) + "</code>." : "") +
          " Try picking different columns below."
      };
    },
    "skipped-rows": function (issue) {
      return {
        tone: "warn",
        title: "We skipped " + issue.count + (issue.count === 1 ? " row" : " rows"),
        body: "These did not have both a month and an amount, so we left them out. Usually that is a total row, a note, or a blank spacer.<br>" +
          issue.rejected.slice(0, 4).map(function (row) {
            return "Row " + row.line + ": <code>" + escapeHtml(row.date || "empty") + "</code> and <code>" +
              escapeHtml(row.value || "empty") + "</code> (" + row.why + ")";
          }).join("<br>")
      };
    },
    duplicates: function (issue) {
      return {
        tone: "ask",
        title: issue.count + (issue.count === 1 ? " month appears" : " months appear") + " more than once",
        body: "For example " + issue.months.map(NWF.chart.prettyMonth).join(", ") + ". Which one should we keep?",
        choices: {
          name: "duplicates",
          current: issue.strategy,
          options: [["last", "Keep the last one"], ["first", "Keep the first one"], ["average", "Average them"]]
        }
      };
    },
    "date-order": function (issue) {
      return {
        tone: "ask",
        title: "Your dates could be read two ways",
        body: "A date like <code>" + escapeHtml(issue.sample) + "</code> is ambiguous. We read it as " +
          (issue.dayFirst ? "day first, the way most of the world writes dates" : "month first, the American way") +
          (issue.guessed ? ", because that gives a cleaner run of months." : ".") + " Is that right?",
        choices: {
          name: "dayFirst",
          current: issue.dayFirst ? "day" : "month",
          options: [["month", "Month first (3/4 is March)"], ["day", "Day first (3/4 is April)"]]
        }
      };
    },
    gaps: function (issue) {
      return {
        tone: "warn",
        title: "We filled " + issue.count + " missing " + (issue.count === 1 ? "month" : "months"),
        body: "The models need one figure per month with no holes, so we drew a straight line between the months either side. Filled months are shaded on the Your data tab, and you can type over any of them."
      };
    },
    reordered: function () {
      return { tone: "good", title: "We put your months in order", body: "Some rows were out of sequence, so we sorted them oldest to newest." };
    },
    "short-history": function (issue) {
      return {
        tone: "warn",
        title: "That is only " + issue.count + " months of history",
        body: "The models will still run, but with fewer than " + issue.wanted +
          " months the trend estimates get jumpy. Add more history when you have it."
      };
    },
    "not-positive": function () {
      return {
        tone: "warn",
        title: "Your most recent net worth is at or below zero",
        body: "The two growth rate models need positive numbers, so they will use your first positive month onward. The other three work as normal."
      };
    }
  };

  function escapeHtml(text) {
    return String(text).replace(/[&<>"]/g, function (character) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[character];
    });
  }

  function openReview() {
    var result = currentInspection();
    var book = pending.book;

    $("reviewSubtitle").textContent = book.name +
      (book.sheets.length > 1 ? " · " + book.sheets.length + " sheets" : "");

    var blocks = [];

    if (book.sheets.length > 1) {
      blocks.push(
        '<div class="field"><label for="sheetPick">Which sheet holds your history?</label>' +
        '<select id="sheetPick">' + book.sheets.map(function (sheet, index) {
          return '<option value="' + index + '"' + (index === pending.sheetIndex ? " selected" : "") + ">" +
            escapeHtml(sheet.name) + "</option>";
        }).join("") + "</select></div>"
      );
    }

    var dateOptions = (result.dateCandidates || []);
    var valueOptions = (result.valueCandidates || []);

    blocks.push(
      '<div class="grid-fields">' +
      columnPicker("dateColPick", "Column with the month", dateOptions, result.mapping && result.mapping.dateCol) +
      columnPicker("valueColPick", "Column with net worth", valueOptions, result.mapping && result.mapping.valueCol) +
      "</div>"
    );

    (result.issues || []).forEach(function (issue) {
      var builder = ISSUE_COPY[issue.kind];
      if (!builder) return;
      var copy = builder(issue);
      var toneClass = copy.tone === "stop" ? "stop" : copy.tone === "good" ? "good" : "";
      var choices = "";

      if (copy.choices) {
        choices = '<div class="actions">' + copy.choices.options.map(function (option) {
          return '<button type="button" class="chip" data-choice="' + copy.choices.name + '" data-value="' +
            option[0] + '" aria-pressed="' + (copy.choices.current === option[0]) + '">' + option[1] + "</button>";
        }).join("") + "</div>";
      }

      blocks.push('<div class="issue ' + toneClass + '"><div><h4>' + copy.title + "</h4><p>" +
        copy.body + "</p>" + choices + "</div></div>");
    });

    if (result.ok && result.rows.length) {
      blocks.push(previewTable(result.rows));
      $("reviewCount").textContent = result.rows.length + " months, " +
        NWF.chart.prettyMonth(result.rows[0].month) + " to " +
        NWF.chart.prettyMonth(result.rows[result.rows.length - 1].month);
      $("confirmImport").disabled = false;
    } else {
      $("reviewCount").textContent = "";
      $("confirmImport").disabled = true;
    }

    $("reviewBody").innerHTML = blocks.join("");
    wireReviewControls();
    if (!$("reviewDialog").open) $("reviewDialog").showModal();
  }

  function columnPicker(id, label, options, selected) {
    if (!options.length) {
      return '<div class="field"><label for="' + id + '">' + label +
        '</label><select id="' + id + '" disabled><option>none found</option></select>' +
        '<span class="hint">Nothing in this sheet looks like that. Try another sheet.</span></div>';
    }

    return '<div class="field"><label for="' + id + '">' + label + "</label>" +
      '<select id="' + id + '">' + options.map(function (option) {
        return '<option value="' + option.index + '"' + (option.index === selected ? " selected" : "") + ">" +
          escapeHtml(option.label) + "</option>";
      }).join("") + "</select>" +
      '<span class="hint">First value: ' + escapeHtml(
        (options.find(function (o) { return o.index === selected; }) || options[0]).sample || "empty") + "</span></div>";
  }

  function previewTable(rows) {
    var render = function (row) {
      return "<tr><td>" + NWF.chart.prettyMonth(row.month) + "</td><td>" + NWF.views.money(row.value) +
        "</td><td>" + (row.filled ? '<span class="badge">filled in</span>' : "") + "</td></tr>";
    };

    var body = rows.length <= 6
      ? rows.map(render).join("")
      : rows.slice(0, 3).map(render).join("") +
        '<tr><td colspan="3" class="muted" style="text-align:center">' +
        (rows.length - 6) + " more months</td></tr>" +
        rows.slice(-3).map(render).join("");

    return '<div><h4 style="font-size:13px;margin-bottom:6px">Here is what we read</h4>' +
      '<table><thead><tr><th scope="col">Month</th><th scope="col">Net worth</th><th scope="col"></th></tr></thead><tbody>' +
      body + "</tbody></table></div>";
  }

  function wireReviewControls() {
    var sheetPick = $("sheetPick");
    if (sheetPick) {
      sheetPick.addEventListener("change", function () {
        pending.sheetIndex = +sheetPick.value;
        pending.overrides = {};
        openReview();
      });
    }

    ["dateColPick", "valueColPick"].forEach(function (id) {
      var select = $(id);
      if (!select || select.disabled) return;
      select.addEventListener("change", function () {
        pending.overrides[id === "dateColPick" ? "dateCol" : "valueCol"] = +select.value;
        openReview();
      });
    });

    $("reviewBody").querySelectorAll("[data-choice]").forEach(function (button) {
      button.addEventListener("click", function () {
        var choice = button.dataset.choice;
        if (choice === "duplicates") {
          pending.overrides.duplicates = button.dataset.value;
        } else if (choice === "dayFirst") {
          pending.overrides.dayFirst = button.dataset.value === "day";
        }
        openReview();
      });
    });
  }

  function commitImport() {
    var result = currentInspection();
    if (!result.ok || !result.rows.length) return;

    var startedAt = Date.now();
    showLoader("Running the models");

    window.setTimeout(function () {
      store.setRows(result.rows.map(function (row) {
        return { month: row.month, value: Math.round(row.value * 100) / 100, filled: !!row.filled };
      }), state.isDemo ? null : "your previous data", false);

      store.patchSettings({ savings: null, startIndex: startIndexFor(state.settings.windowPreset) });

      afterAtLeast(startedAt, function () {
        hideLoader();
        pending = null;
        showTab("forecast");
        announce("Loaded " + result.rows.length + " months. Your chart is ready.");
      });
    }, 30);
  }

  /* ================= window + settings ================= */

  function startIndexFor(preset) {
    var months = WINDOW_PRESETS[preset];
    if (!months || months === Infinity) return 0;
    return Math.max(0, state.rows.length - months);
  }

  function availablePresets() {
    return Object.keys(WINDOW_PRESETS).filter(function (key) {
      return key === "all" || state.rows.length > WINDOW_PRESETS[key] * 0.5;
    });
  }

  /* ================= rendering ================= */

  function render() {
    var rows = state.rows;
    var hasData = rows.length >= 3;

    $("loadedState").hidden = !hasData;
    $("demoBanner").hidden = !state.isDemo;
    $("demoNotice").hidden = !state.isDemo;
    $("rememberToggle").checked = state.remember;
    $("rememberToggle").disabled = state.isDemo;

    renderLedger();

    if (!hasData) {
      $("dataSummary").textContent = rows.length
        ? "Only " + rows.length + " months so far. The models need at least three."
        : "Nothing loaded yet.";
      return;
    }

    var settings = state.settings;
    var forecast = NWF.models.run(rows.map(function (row) { return row.value; }), settings);

    NWF.views.renderTiles($("tiles"), rows, forecast);
    NWF.views.renderCards($("cards"), rows, forecast, settings);
    NWF.views.renderGuide($("guide"), rows, forecast, settings);
    NWF.views.renderScenario($("scenarioReadout"), rows, forecast, settings);
    NWF.views.renderForecastTable($("forecastTable"), rows, forecast, settings);
    NWF.views.renderLegend($("legend"), state.visible);
    NWF.views.renderLogFigures($("logFigures"), rows, forecast, { monthly: $("logMonthly"), annual: $("logAnnual") });

    chartContext = NWF.chart.render($("chart"), {
      rows: rows,
      forecast: forecast,
      visible: state.visible,
      startIndex: forecast.startIndex
    });

    wireChart();
    wireLegend();
    renderWindowControls(forecast);
    renderScenarioControls(forecast);

    $("dataSummary").textContent = rows.length + " months, " +
      NWF.chart.prettyMonth(rows[0].month) + " to " + NWF.chart.prettyMonth(rows[rows.length - 1].month) +
      ", ending at " + NWF.views.money(rows[rows.length - 1].value) + ".";
    // There is always a way back: the same button reopens the import window,
    // which offers the example numbers as one of its options.
    $("tryYourDataInline").textContent = state.isDemo ? "Use my numbers" : "Try with different data";
  }

  function renderWindowControls(forecast) {
    var allowed = availablePresets();
    document.querySelectorAll("[data-window]").forEach(function (button) {
      button.hidden = allowed.indexOf(button.dataset.window) === -1;
      button.setAttribute("aria-pressed", String(button.dataset.window === state.settings.windowPreset));
    });

    var select = $("windowStart");
    if (select.options.length !== state.rows.length) {
      select.innerHTML = state.rows.map(function (row, index) {
        return '<option value="' + index + '">' + NWF.chart.prettyMonth(row.month) + "</option>";
      }).join("");
    }
    select.value = String(forecast.startIndex);

    var note = "Fitting the three trend models on " + forecast.windowMonths + " months, " +
      NWF.chart.prettyMonth(state.rows[forecast.startIndex].month) + " to " +
      NWF.chart.prettyMonth(state.rows[state.rows.length - 1].month) + ".";

    if (forecast.logClampedAt !== null) {
      note += " The two growth rate models start at " +
        NWF.chart.prettyMonth(state.rows[forecast.logClampedAt].month) +
        ", your first month above zero.";
    }
    if (forecast.cagrBaseTooSmall) {
      note += " Heads up: a starting balance of " + NWF.views.money(forecast.cagr.base) +
        " makes the growth rate models meaningless here. Hide them in the legend, or start later.";
    }
    if (chartContext && chartContext.offScale.length) {
      var names = chartContext.offScale.map(function (key) { return NWF.views.TITLES[key]; });
      note += " " + names.join(" and ") + (names.length > 1 ? " run" : " runs") +
        " off the top so the rest stay readable, with the true figure marked by an arrow.";
    }
    $("windowNote").textContent = note;
  }

  function renderScenarioControls(forecast) {
    var settings = state.settings;
    pressGroup("[data-scenario]", function (button) { return button.dataset.scenario === settings.scenario; });

    $("rampField").hidden = settings.scenario !== "ramp";
    $("downshiftAmountField").hidden = settings.scenario !== "downshift";
    $("downshiftWhenField").hidden = settings.scenario !== "downshift";

    if (document.activeElement !== $("savingsInput")) $("savingsInput").value = Math.round(forecast.savings);
    $("savingsHint").textContent = "Worked out from your last " + forecast.savingsWindow + " months: " +
      NWF.views.money(forecast.derivedSavings) + " a month. Type over it to change.";
    $("rampHint").textContent = "Reaches " +
      NWF.views.money(forecast.savings + settings.rampStep * (forecast.horizon - 1)) + " a month by the end.";

    // The downshift months and the horizon have to agree, so rebuild the list
    // whenever the horizon changes rather than only on first paint.
    var when = $("downshiftWhen");
    var forward = NWF.chart.futureMonths(state.rows[state.rows.length - 1].month, forecast.horizon);
    var offsets = [0];
    for (var step = 5; step < forecast.horizon - 1; step += 6) offsets.push(step);

    var signature = forecast.horizon + ":" + forward[0];
    if (when.dataset.signature !== signature) {
      when.dataset.signature = signature;
      when.innerHTML = offsets.map(function (offset) {
        return '<option value="' + offset + '">' +
          (offset === 0 ? "Right away (" + NWF.chart.prettyMonth(forward[0]) + ")" : NWF.chart.prettyMonth(forward[offset])) +
          "</option>";
      }).join("");
    }
    if (settings.downshiftAt > forecast.horizon - 1) {
      store.patchSettings({ downshiftAt: 0 });
      return;
    }
    when.value = String(offsets.indexOf(settings.downshiftAt) === -1 ? 0 : settings.downshiftAt);

    var horizon = $("horizonYears");
    if (!horizon.options.length) {
      horizon.innerHTML = NWF.models.HORIZON_CHOICES.map(function (years) {
        return '<option value="' + years + '">' + years + (years === 1 ? " year" : " years") + "</option>";
      }).join("");
    }
    horizon.value = String(forecast.horizonYears);
  }

  function renderLedger() {
    var body = $("ledgerBody");
    if (!state.rows.length) {
      body.innerHTML = '<tr><td colspan="4" class="muted" style="text-align:center;padding:26px">' +
        "No data yet. Add a file on the Forecast tab.</td></tr>";
      return;
    }

    body.innerHTML = state.rows.map(function (row, index) {
      return '<tr class="' + (row.filled ? "filled" : "") + '">' +
        '<td><input type="month" value="' + row.month + '" data-index="' + index + '" data-field="month" aria-label="Month for row ' + (index + 1) + '"></td>' +
        '<td><input type="number" step="0.01" value="' + row.value + '" data-index="' + index + '" data-field="value" aria-label="Net worth for ' + NWF.chart.prettyMonth(row.month) + '"></td>' +
        '<td>' + (row.filled ? '<span class="badge">filled in</span>' : '<span class="muted" style="font-size:12px">from your file</span>') + "</td>" +
        '<td><button class="btn quiet" data-remove="' + index + '" aria-label="Remove ' + NWF.chart.prettyMonth(row.month) + '">Remove</button></td></tr>';
    }).join("");
  }

  /* ================= chart interaction ================= */

  function readoutAt(index) {
    if (!chartContext) return "";
    var forecast = NWF.models.run(state.rows.map(function (row) { return row.value; }), state.settings);
    var lines = [];
    var dots = "";

    if (index <= chartContext.lastHistoryIndex) {
      var value = chartContext.historyValues[index];
      dots = '<circle cx="' + chartContext.xAt(index) + '" cy="' + chartContext.yAt(value) +
        '" r="4.5" fill="var(--history)" stroke="var(--surface)" stroke-width="2"/>';
      lines.push(["Your net worth", NWF.views.money(value), null]);
    } else {
      var step = index - chartContext.lastHistoryIndex - 1;
      if (state.visible.simulation) {
        lines.push(["80% of outcomes", NWF.chart.niceMoney(forecast.band.low[step]) + " to " +
          NWF.chart.niceMoney(forecast.band.high[step]), null]);
      }
      NWF.chart.SERIES.filter(function (series) { return state.visible[series.key]; })
        .slice()
        .sort(function (a, b) { return forecast.series[b.key][step] - forecast.series[a.key][step]; })
        .forEach(function (series) {
          dots += '<circle cx="' + chartContext.xAt(index) + '" cy="' + chartContext.yAt(forecast.series[series.key][step]) +
            '" r="4" fill="var(' + series.token + ')" stroke="var(--surface)" stroke-width="2"/>';
          lines.push([series.name, NWF.chart.niceMoney(forecast.series[series.key][step]), series]);
        });
    }

    $("crosshairDots").innerHTML = dots;
    $("crosshairLine").setAttribute("x1", chartContext.xAt(index));
    $("crosshairLine").setAttribute("x2", chartContext.xAt(index));
    $("crosshair").style.opacity = 1;

    $("tooltip").innerHTML = '<div class="when">' + NWF.chart.prettyMonth(chartContext.months[index]) + "</div>" +
      lines.map(function (line) {
        return '<div class="line"><span>' + (line[2] ? NWF.chart.dashGlyph(line[2].dash, line[2].token, 20) : "") +
          line[0] + "</span><b>" + line[1] + "</b></div>";
      }).join("");

    return NWF.chart.prettyMonth(chartContext.months[index]) + ". " +
      lines.map(function (line) { return line[0] + " " + line[1]; }).join(". ");
  }

  function hideCrosshair() {
    var crosshair = $("crosshair");
    if (crosshair) crosshair.style.opacity = 0;
    $("tooltip").style.opacity = 0;
  }

  function wireChart() {
    var svg = document.querySelector("#chart svg");
    var hit = $("hitArea");
    var tooltip = $("tooltip");
    if (!svg || !hit) return;

    hit.addEventListener("mousemove", function (event) {
      var box = svg.getBoundingClientRect();
      var scale = chartContext.width / box.width;
      var offset = (event.clientX - box.left) * scale - chartContext.margin.left;
      var index = Math.round((offset / chartContext.plotWidth) * (chartContext.pointCount - 1));
      index = Math.max(0, Math.min(chartContext.pointCount - 1, index));

      cursor = index;
      readoutAt(index);
      tooltip.style.opacity = 1;
      tooltip.style.left = Math.min(window.innerWidth - tooltip.offsetWidth - 12,
        Math.max(8, event.clientX + 16)) + "px";
      tooltip.style.top = Math.min(window.innerHeight - tooltip.offsetHeight - 12,
        Math.max(8, event.clientY - tooltip.offsetHeight / 2)) + "px";
    });

    hit.addEventListener("mouseleave", hideCrosshair);
  }

  $("chartFrame").addEventListener("keydown", function (event) {
    if (!chartContext) return;
    var step = 0;

    if (event.key === "ArrowRight") step = 1;
    else if (event.key === "ArrowLeft") step = -1;
    else if (event.key === "Home") { cursor = 0; }
    else if (event.key === "End") { cursor = chartContext.pointCount - 1; }
    else return;

    event.preventDefault();
    if (cursor < 0) cursor = chartContext.lastHistoryIndex;
    cursor = Math.max(0, Math.min(chartContext.pointCount - 1, cursor + step * (event.shiftKey ? 12 : 1)));

    $("chartReadout").textContent = readoutAt(cursor);

    var svg = document.querySelector("#chart svg");
    var tooltip = $("tooltip");
    var box = svg.getBoundingClientRect();
    tooltip.style.opacity = 1;
    tooltip.style.left = Math.min(window.innerWidth - tooltip.offsetWidth - 12,
      box.left + box.width * (chartContext.xAt(cursor) / chartContext.width) + 14) + "px";
    tooltip.style.top = (box.top + box.height * 0.4) + "px";
  });

  $("chartFrame").addEventListener("blur", function () { hideCrosshair(); cursor = -1; });

  function wireLegend() {
    $("legend").querySelectorAll("[data-series]").forEach(function (button) {
      button.addEventListener("click", function () {
        var key = button.dataset.series;
        var shown = Object.keys(state.visible).filter(function (name) { return state.visible[name]; });
        if (state.visible[key] && shown.length === 1) {
          announce("Keep at least one forecast on the chart.");
          return;
        }
        store.setVisible(key, !state.visible[key]);
      });
    });
  }

  /* ================= downloads ================= */

  function downloadBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function downloadCsv() {
    var lines = ["Month,Net worth,Source"];
    state.rows.forEach(function (row) {
      lines.push(row.month + "," + row.value + "," + (row.filled ? "filled in" : "from your file"));
    });
    downloadBlob(new Blob([lines.join("\n")], { type: "text/csv" }), "net-worth-data.csv");
    announce("Saved your data as a spreadsheet.");
  }

  function downloadOfflineCopy() {
    var startedAt = Date.now();
    showLoader("Packing everything into one file");

    var assets = ["vendor/fflate.min.js", "assets/workbook.js", "assets/ingest.js", "assets/models.js",
      "assets/chart.js", "assets/views.js", "assets/store.js", "assets/app.js"];

    Promise.all(["assets/styles.css"].concat(assets).map(function (path) {
      return fetch(path).then(function (response) {
        if (!response.ok) throw new Error(path);
        return response.text();
      });
    })).then(function (sources) {
      var css = sources[0];
      var scripts = sources.slice(1);
      // Every replacement is a function so that dollar sequences inside the
      // minified vendor source are never treated as substitution patterns.
      var inline = function (source) {
        return "<script>" + source.replace(/<\/(script)/gi, "<\\/$1") + "<\/script>";
      };
      var payload = scripts.map(inline).join("\n") +
        inline("NWF.store.state.rows=" + JSON.stringify(state.rows) +
          ";NWF.store.state.settings=" + JSON.stringify(state.settings) + ";") +
        "</body>";

      var page = document.documentElement.outerHTML
        .replace(/<link rel="stylesheet"[^>]*>/, function () { return "<style>" + css + "</style>"; })
        .replace(/<script src="[^"]*"><\/script>\s*/g, "")
        .replace(/<\/body>/, function () { return payload; });

      afterAtLeast(startedAt, function () {
        hideLoader();
        downloadBlob(new Blob(["<!doctype html>" + page], { type: "text/html" }), "net-worth-forecast-offline.html");
        announce("Saved a copy you can open without the internet.");
      });
    }).catch(function () {
      afterAtLeast(startedAt, function () {
        hideLoader();
        announce("That only works when the page is served over the web. Your spreadsheet download still works.");
      });
    });
  }

  /* ================= tabs ================= */

  function showTab(name) {
    var map = { forecast: "Forecast", data: "Data" };
    Object.keys(map).forEach(function (key) {
      var isCurrent = key === name;
      $("tab" + map[key]).setAttribute("aria-selected", String(isCurrent));
      $("panel" + map[key]).hidden = !isCurrent;
    });
  }

  /* ================= events ================= */

  function bind() {
    $("uploadButton").addEventListener("click", function () { $("fileInput").click(); });
    $("tryYourData").addEventListener("click", openImport);
    $("tryYourDataInline").addEventListener("click", openImport);
    $("replaceData").addEventListener("click", openImport);
    $("closeImport").addEventListener("click", closeImport);

    $("pasteBox").addEventListener("input", function (event) {
      updatePasteStatus(event.target.value);
    });

    $("readPaste").addEventListener("click", function () {
      readPastedText($("pasteBox").value);
    });

    // Paste anywhere on the page, as long as the person is not typing in a field.
    document.addEventListener("paste", function (event) {
      var target = event.target;
      var typing = target && (target.tagName === "INPUT" || target.isContentEditable);
      if (typing) return;

      var text = event.clipboardData && event.clipboardData.getData("text/plain");
      if (!looksTabular(text)) return;

      if (target && target.id === "pasteBox") {
        // Let it land in the box, then report what we can see in it.
        window.setTimeout(function () { updatePasteStatus($("pasteBox").value); }, 0);
        return;
      }

      event.preventDefault();
      readPastedText(text);
    });
    $("fileInput").addEventListener("change", function (event) {
      handleFiles(event.target.files);
      event.target.value = "";
    });

    var dragDepth = 0;
    ["dragenter", "dragover"].forEach(function (type) {
      document.addEventListener(type, function (event) {
        if (!event.dataTransfer || event.dataTransfer.types.indexOf("Files") === -1) return;
        event.preventDefault();
        if (type === "dragenter") dragDepth++;
        document.body.classList.add("dragging");
      });
    });
    document.addEventListener("dragleave", function () {
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) document.body.classList.remove("dragging");
    });
    document.addEventListener("drop", function (event) {
      if (!event.dataTransfer) return;
      event.preventDefault();
      dragDepth = 0;
      document.body.classList.remove("dragging");
      handleFiles(event.dataTransfer.files);
    });

    $("loadSample").addEventListener("click", function () {
      closeImport();
      store.setRows(JSON.parse(JSON.stringify(NWF.demo.rows)), null, true);
      showTab("forecast");
      announce("Back to the example numbers.");
    });

    $("reviewDialog").addEventListener("close", function () {
      if ($("reviewDialog").returnValue === "confirm") commitImport();
      else pending = null;
    });

    document.querySelectorAll("[data-window]").forEach(function (button) {
      button.addEventListener("click", function () {
        store.patchSettings({
          windowPreset: button.dataset.window,
          startIndex: startIndexFor(button.dataset.window)
        });
      });
    });

    $("windowStart").addEventListener("change", function (event) {
      store.patchSettings({ windowPreset: "custom", startIndex: +event.target.value });
    });

    document.querySelectorAll("[data-scenario]").forEach(function (button) {
      button.addEventListener("click", function () {
        store.patchSettings({ scenario: button.dataset.scenario });
      });
    });

    var settle = function (task) {
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(task, 110);
    };

    [["savingsInput", "savings"], ["returnInput", "annualReturn"],
     ["rampInput", "rampStep"], ["downshiftInput", "downshiftTo"]].forEach(function (pair) {
      $(pair[0]).addEventListener("input", function (event) {
        var value = parseFloat(event.target.value);
        if (!isFinite(value)) return;
        settle(function () {
          var change = {};
          change[pair[1]] = value;
          store.patchSettings(change);
        });
      });
    });

    $("downshiftWhen").addEventListener("change", function (event) {
      store.patchSettings({ downshiftAt: +event.target.value });
    });

    $("horizonYears").addEventListener("change", function (event) {
      store.patchSettings({ horizonYears: +event.target.value });
    });

    $("tiles").addEventListener("change", function (event) {
      var input = event.target;
      if (!input.dataset || input.dataset.milestone === undefined) return;

      var amount = NWF.ingest.parseAmount(input.value);
      var milestones = (state.settings.milestones || [null, null]).slice();

      if (amount === null || amount <= 0) {
        announce("That target did not look like an amount, so we left it alone.");
        render();
        return;
      }

      milestones[+input.dataset.milestone] = amount;
      store.patchSettings({ milestones: milestones });
    });

    var showAs = function (mode) {
      var asTable = mode === "table";
      $("forecastTable").hidden = !asTable;
      $("chartFrame").hidden = asTable;
      $("legend").hidden = asTable;
      $("showTable").setAttribute("aria-pressed", String(asTable));
      $("showChart").setAttribute("aria-pressed", String(!asTable));
    };
    $("showChart").addEventListener("click", function () { showAs("chart"); });
    $("showTable").addEventListener("click", function () { showAs("table"); });

    $("ledgerBody").addEventListener("change", function (event) {
      var input = event.target;
      if (!input.dataset || input.dataset.index === undefined) return;

      var rows = state.rows.map(function (row) { return Object.assign({}, row); });
      var row = rows[+input.dataset.index];

      if (input.dataset.field === "month") {
        if (!/^\d{4}-\d{2}$/.test(input.value)) return;
        if (input.value === row.month) return;      // nothing actually changed
        row.month = input.value;
      } else {
        var value = parseFloat(input.value);
        if (!isFinite(value)) return;
        if (value === row.value) return;            // nothing actually changed
        row.value = value;
      }
      row.filled = false;

      store.setRows(NWF.ingest.tidy(rows), "that edit");
      announce("Updated " + NWF.chart.prettyMonth(row.month) + ".", "Undo", function () {
        store.undo();
        announce("Change undone.");
      });
    });

    $("ledgerBody").addEventListener("click", function (event) {
      var button = event.target.closest("[data-remove]");
      if (!button) return;

      var index = +button.dataset.remove;
      var removed = state.rows[index];
      var rows = state.rows.filter(function (unused, position) { return position !== index; });

      store.setRows(NWF.ingest.tidy(rows), "that month");
      announce("Removed " + NWF.chart.prettyMonth(removed.month) + ".", "Undo", function () {
        store.undo();
        announce("Month restored.");
      });
    });

    $("addRow").addEventListener("click", function () {
      var rows = state.rows.map(function (row) { return Object.assign({}, row); });
      var lastMonth = rows.length ? rows[rows.length - 1].month : new Date().toISOString().slice(0, 7);
      var next = NWF.ingest.ordinalToMonth(NWF.ingest.monthToOrdinal(lastMonth) + 1);
      rows.push({ month: next, value: rows.length ? rows[rows.length - 1].value : 0, filled: false });

      store.setRows(rows, "that month");
      showTab("data");
      announce("Added " + NWF.chart.prettyMonth(next) + ". Type the real figure over it.");
    });

    $("clearData").addEventListener("click", function () {
      if (!state.rows.length || state.isDemo) return;
      store.clear(NWF.demo.rows);
      announce("Cleared your numbers from this device.", "Undo", function () {
        store.undo();
        store.setRows(state.rows, null, false);
        announce("Your data is back.");
      });
    });

    $("rememberToggle").addEventListener("change", function (event) {
      store.setRemember(event.target.checked);
      announce(event.target.checked
        ? "We will keep your data in this browser."
        : "We will forget your data when you close this tab.");
    });

    $("downloadCsv").addEventListener("click", downloadCsv);
    $("downloadCopy").addEventListener("click", downloadOfflineCopy);

    $("tabForecast").addEventListener("click", function () { showTab("forecast"); });
    $("tabData").addEventListener("click", function () { showTab("data"); });

    var themes = { themeLight: "light", themeDark: "dark", themeSystem: null };
    Object.keys(themes).forEach(function (id) {
      $(id).addEventListener("click", function () {
        if (themes[id]) document.documentElement.setAttribute("data-theme", themes[id]);
        else document.documentElement.removeAttribute("data-theme");
        pressGroup("[id^=theme]", function (button) { return button.id === id; });
        window.requestAnimationFrame(render);
      });
    });

    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", function () {
      window.requestAnimationFrame(render);
    });
  }

  /* ================= start ================= */

  store.subscribe(function () { render(); });
  bind();

  if (store.load()) {
    render();
    announce("Picked up where you left off, " + state.rows.length + " months.");
  } else {
    store.setRows(JSON.parse(JSON.stringify(NWF.demo.rows)), null, true);
  }

  NWF.app = { render: render, handleFiles: handleFiles };
})(window.NWF = window.NWF || {});
