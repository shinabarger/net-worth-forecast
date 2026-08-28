/**
 * ingest.js
 *
 * Takes a raw grid and works out which column holds the month and which holds
 * the net worth, then reports anything it is unsure about so the person can
 * correct it before we chart anything.
 *
 * The rule throughout: guess confidently, show the guess, and make it one click
 * to change.
 */
(function (NWF) {
  "use strict";

  var MONTH_NAMES = ["january", "february", "march", "april", "may", "june",
    "july", "august", "september", "october", "november", "december"];

  var DATE_HEADER = /\b(date|month|period|when|as of|ending|year)\b/i;
  var VALUE_HEADER = /\b(net.?worth|networth|net|worth|balance|total|value|amount|equity|savings)\b/i;
  var IGNORE_HEADER = /\b(asset|liabilit|debt|note|comment|change|delta|diff|%|percent)\b/i;

  var MIN_MONTHS_FOR_MODELS = 24;
  var HEADER_SCAN_DEPTH = 25;

  /* ---- value parsing --------------------------------------------------- */

  /**
   * Works out which of the comma and the dot is the decimal point. Whichever
   * comes last wins when both appear. On its own, a comma with three digits
   * after it is a thousands separator, which is what makes "$210,500" read as
   * two hundred and ten thousand rather than two hundred and ten.
   */
  function normalizeSeparators(text) {
    var commas = (text.match(/,/g) || []).length;
    var dots = (text.match(/\./g) || []).length;

    if (commas && dots) {
      return text.lastIndexOf(",") > text.lastIndexOf(".")
        ? text.replace(/\./g, "").replace(",", ".")
        : text.replace(/,/g, "");
    }
    if (commas) {
      return commas === 1 && /,\d{1,2}$/.test(text) ? text.replace(",", ".") : text.replace(/,/g, "");
    }
    if (dots > 1) {
      return text.replace(/\./g, "");
    }
    return text;
  }

  function parseAmount(input) {
    if (typeof input === "number") return isFinite(input) ? input : null;
    if (input instanceof Date) return null;
    if (typeof input !== "string") return null;

    var text = input.trim();
    if (!text) return null;

    var negative = false;
    if (/^\(.*\)$/.test(text)) { negative = true; text = text.slice(1, -1); }

    text = text.replace(/[\s  ]/g, "").replace(/[$£€¥₹]/g, "");

    if (/-$/.test(text)) { negative = true; text = text.slice(0, -1); }
    if (/^-/.test(text)) { negative = true; text = text.slice(1); }
    if (/^\+/.test(text)) text = text.slice(1);

    text = normalizeSeparators(text);

    var multiplier = 1;
    var suffix = /([kmb])$/i.exec(text);
    if (suffix) {
      multiplier = { k: 1e3, m: 1e6, b: 1e9 }[suffix[1].toLowerCase()];
      text = text.slice(0, -1);
    }

    if (!/^\d*\.?\d+$/.test(text)) return null;

    var amount = parseFloat(text) * multiplier;
    if (!isFinite(amount)) return null;
    return negative ? -amount : amount;
  }

  /* ---- month parsing --------------------------------------------------- */

  function makeMonth(year, month) {
    if (!(year >= 1900 && year <= 2200)) return null;
    if (!(month >= 1 && month <= 12)) return null;
    return year + "-" + String(month).padStart(2, "0");
  }

  function monthFromName(text) {
    var lower = text.toLowerCase();
    for (var i = 0; i < 12; i++) {
      if (lower.indexOf(MONTH_NAMES[i].slice(0, 3)) === 0) return i + 1;
    }
    return 0;
  }

  function editDistance(a, b) {
    var previous = [];
    for (var j = 0; j <= b.length; j++) previous[j] = j;

    for (var i = 1; i <= a.length; i++) {
      var current = [i];
      for (var k = 1; k <= b.length; k++) {
        current[k] = Math.min(
          previous[k] + 1,
          current[k - 1] + 1,
          previous[k - 1] + (a.charAt(i - 1) === b.charAt(k - 1) ? 0 : 1)
        );
      }
      previous = current;
    }

    return previous[b.length];
  }

  /**
   * Forgiving month name matching, because people type "Sept", "Feberuary" and
   * "Noverber" and none of that should cost them their data.
   */
  function fuzzyMonthFromName(text) {
    var word = String(text).toLowerCase().replace(/[^a-z]/g, "");
    if (word.length < 3) return 0;

    var exact = monthFromName(word);
    if (exact) return exact;

    var best = 0;
    var bestDistance = 99;

    for (var i = 0; i < 12; i++) {
      var name = MONTH_NAMES[i];
      if (name.indexOf(word) === 0) return i + 1;

      var allowed = word.length <= 4 ? 1 : 2;
      var distance = Math.min(editDistance(word, name), editDistance(word, name.slice(0, word.length)));
      if (distance <= allowed && distance < bestDistance) { bestDistance = distance; best = i + 1; }
    }

    return best;
  }

  function expandTwoDigitYear(year) {
    return year < 100 ? (year < 70 ? 2000 + year : 1900 + year) : year;
  }

  /**
   * Returns { month, ambiguous } where ambiguous flags a numeric date whose
   * first two parts could each be the month.
   */
  function parseMonth(input, preferDayFirst) {
    if (input instanceof Date && !isNaN(input)) {
      return { month: makeMonth(input.getUTCFullYear(), input.getUTCMonth() + 1), ambiguous: false };
    }

    if (typeof input === "number" && isFinite(input)) {
      if (input > 20000 && input < 80000) {
        var fromSerial = NWF.workbook.serialToDate(input);
        return { month: makeMonth(fromSerial.getUTCFullYear(), fromSerial.getUTCMonth() + 1), ambiguous: false };
      }
      if (input >= 1900 && input <= 2200) return { month: null, ambiguous: false };
      return { month: null, ambiguous: false };
    }

    if (typeof input !== "string") return { month: null, ambiguous: false };

    var text = input.trim().replace(/ /g, " ");
    if (!text) return { month: null, ambiguous: false };

    // ISO first: 2013-08 or 2013-08-01
    var iso = /^(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?$/.exec(text);
    if (iso) {
      return { month: makeMonth(+iso[1], +iso[2]), ambiguous: false };
    }

    // Named month: "August 2013", "Aug-13", "Aug 2013", "2013 August"
    var named = /([A-Za-z]{3,9})[\s\-.,]*(\d{2,4})/.exec(text);
    if (named) {
      var namedMonth = monthFromName(named[1]);
      if (namedMonth) {
        return { month: makeMonth(expandTwoDigitYear(+named[2]), namedMonth), ambiguous: false };
      }
    }
    var namedReversed = /(\d{4})[\s\-.,]*([A-Za-z]{3,9})/.exec(text);
    if (namedReversed) {
      var reversedMonth = monthFromName(namedReversed[2]);
      if (reversedMonth) {
        return { month: makeMonth(+namedReversed[1], reversedMonth), ambiguous: false };
      }
    }

    // Numeric with separators. Empty middle parts are tolerated, so "4//2017" works.
    var parts = text.split(/[\/\-.\s]+/).filter(function (piece) { return piece !== ""; });
    if (parts.length >= 2 && parts.every(function (piece) { return /^\d+$/.test(piece); })) {
      var numbers = parts.map(Number);

      // Year in front: 2017/4
      if (numbers[0] > 31) {
        return { month: makeMonth(numbers[0], numbers[1]), ambiguous: false };
      }

      var year = expandTwoDigitYear(numbers[numbers.length - 1]);
      var first = numbers[0];
      var second = parts.length >= 3 ? numbers[1] : 1;

      if (first > 12) return { month: makeMonth(year, second), ambiguous: false };
      if (second > 12) return { month: makeMonth(year, first), ambiguous: false };

      var chosen = preferDayFirst && parts.length >= 3 ? second : first;
      var couldBeEither = parts.length >= 3 && first <= 12 && second <= 12 && first !== second;
      return { month: makeMonth(year, chosen), ambiguous: couldBeEither };
    }

    // Last resort: let the browser try, but only for text that looks like a date
    if (/\d/.test(text) && text.length <= 32) {
      var parsed = new Date(text);
      if (!isNaN(parsed)) {
        return { month: makeMonth(parsed.getFullYear(), parsed.getMonth() + 1), ambiguous: false };
      }
    }

    return { month: null, ambiguous: false };
  }

  /* ---- free-form lines -------------------------------------------------- */

  var MONEY_TOKEN = /\(?\s*-?\s*[$£€¥₹]?\s*\d[\d,. ]*\d\s*[kmb]?\s*\)?|\(?\s*-?\s*[$£€¥₹]?\s*\d\s*[kmb]?\s*\)?/gi;

  /**
   * Pulls a month and an amount out of one line of ordinary typing, with no
   * delimiter required. "October 2025  $100k" and "Octber-25 100000" both work.
   * Returns null when the line does not hold both.
   */
  function readLooseLine(line) {
    var text = String(line).replace(/\u00a0/g, " ").trim();
    if (!text) return null;

    var month = null;
    var remainder = null;

    var iso = /(^|[^\d])(\d{4})[-\/.](\d{1,2})(?:[-\/.]\d{1,2})?(?![\d])/.exec(text);
    if (iso) {
      month = makeMonth(+iso[2], +iso[3]);
      remainder = text.replace(iso[0], " ");
    }

    if (!month) {
      var named = /([A-Za-z]{3,12})\.?[\s,\-\/]*(?:of\s*)?['’]?(\d{2,4})(?![\d])/.exec(text);
      if (named) {
        var namedMonth = fuzzyMonthFromName(named[1]);
        if (namedMonth) {
          month = makeMonth(expandTwoDigitYear(+named[2]), namedMonth);
          remainder = text.replace(named[0], " ");
        }
      }
    }

    if (!month) {
      var numeric = /(^|[^\d])(\d{1,2})[-\/.](?:\d{1,2})?[-\/.]?(\d{2,4})(?![\d])/.exec(text);
      if (numeric) {
        month = makeMonth(expandTwoDigitYear(+numeric[3]), +numeric[2]);
        remainder = text.replace(numeric[0], " ");
      }
    }

    if (!month) return null;

    MONEY_TOKEN.lastIndex = 0;
    var tokens = remainder.match(MONEY_TOKEN) || [];
    for (var i = tokens.length - 1; i >= 0; i--) {
      var amount = parseAmount(tokens[i].trim());
      if (amount !== null) return { month: month, value: amount };
    }

    return null;
  }

  /**
   * Turns loosely typed lines into the same two column grid a spreadsheet
   * produces, so the rest of the pipeline does not need to know the difference.
   * Returns null when too few lines make sense to be worth offering.
   */
  function looseGrid(text) {
    var lines = String(text).replace(/\r/g, "").split("\n");
    var rows = [["Month", "Net worth"]];
    var missed = [];

    lines.forEach(function (line, index) {
      if (!line.trim()) return;
      var found = readLooseLine(line);
      if (found) rows.push([found.month, found.value]);
      else missed.push({ line: index + 1, text: line.trim().slice(0, 60) });
    });

    return { grid: rows, understood: rows.length - 1, missed: missed };
  }

  /* ---- month arithmetic ------------------------------------------------ */

  function monthToOrdinal(month) {
    var parts = month.split("-");
    return +parts[0] * 12 + (+parts[1] - 1);
  }

  function ordinalToMonth(ordinal) {
    return Math.floor(ordinal / 12) + "-" + String((ordinal % 12) + 1).padStart(2, "0");
  }

  function monthsBetween(from, to) {
    return monthToOrdinal(to) - monthToOrdinal(from);
  }

  /* ---- column detection ------------------------------------------------ */

  function isBlank(value) {
    return value === "" || value === null || value === undefined;
  }

  function trimGrid(grid) {
    var rows = grid.filter(function (row) {
      return row.some(function (cell) { return !isBlank(cell); });
    });
    if (!rows.length) return [];
    var width = rows[0].length;
    var keep = [];
    for (var col = 0; col < width; col++) {
      var hasContent = rows.some(function (row) { return !isBlank(row[col]); });
      if (hasContent) keep.push(col);
    }
    return { rows: rows.map(function (row) { return keep.map(function (c) { return row[c]; }); }), keep: keep };
  }

  function scoreDateColumn(grid, headerRow, col) {
    var seen = 0;
    var parsed = 0;
    for (var row = headerRow + 1; row < grid.length; row++) {
      var cell = grid[row][col];
      if (isBlank(cell)) continue;
      seen++;
      if (parseMonth(cell, false).month) parsed++;
      if (seen >= 200) break;
    }
    return seen >= 3 ? parsed / seen : 0;
  }

  function scoreValueColumn(grid, headerRow, col) {
    var seen = 0;
    var parsed = 0;
    var distinct = {};
    for (var row = headerRow + 1; row < grid.length; row++) {
      var cell = grid[row][col];
      if (isBlank(cell)) continue;
      seen++;
      var amount = parseAmount(cell);
      if (amount !== null) { parsed++; distinct[amount] = 1; }
      if (seen >= 200) break;
    }
    if (seen < 3) return 0;
    if (Object.keys(distinct).length < 2) return 0;
    return parsed / seen;
  }

  function headerTextAt(grid, headerRow, col) {
    var cell = headerRow >= 0 ? grid[headerRow][col] : "";
    return typeof cell === "string" ? cell.trim() : String(cell || "");
  }

  function detectLayout(grid) {
    var best = null;
    var depth = Math.min(HEADER_SCAN_DEPTH, grid.length);
    var width = grid[0] ? grid[0].length : 0;

    for (var headerRow = -1; headerRow < depth; headerRow++) {
      var dateScores = [];
      var valueScores = [];

      for (var col = 0; col < width; col++) {
        dateScores.push(scoreDateColumn(grid, headerRow, col));
        valueScores.push(scoreValueColumn(grid, headerRow, col));
      }

      for (var dateCol = 0; dateCol < width; dateCol++) {
        if (dateScores[dateCol] < 0.6) continue;

        for (var valueCol = 0; valueCol < width; valueCol++) {
          if (valueCol === dateCol || valueScores[valueCol] < 0.6) continue;

          var headerText = headerTextAt(grid, headerRow, valueCol);
          var dateHeaderText = headerTextAt(grid, headerRow, dateCol);

          var score = dateScores[dateCol] * 2 + valueScores[valueCol] * 2;
          if (VALUE_HEADER.test(headerText)) score += 1.5;
          if (/net.?worth/i.test(headerText)) score += 2.5;
          if (IGNORE_HEADER.test(headerText) && !/net.?worth/i.test(headerText)) score -= 2;
          if (DATE_HEADER.test(dateHeaderText)) score += 1;
          if (headerRow >= 0) score += 0.4;
          score -= valueCol * 0.02;

          if (!best || score > best.score) {
            best = { headerRow: headerRow, dateCol: dateCol, valueCol: valueCol, score: score };
          }
        }
      }
    }

    return best;
  }

  function listValueCandidates(grid, headerRow, dateCol) {
    var width = grid[0] ? grid[0].length : 0;
    var candidates = [];
    for (var col = 0; col < width; col++) {
      if (col === dateCol) continue;
      if (scoreValueColumn(grid, headerRow, col) < 0.6) continue;
      candidates.push({
        index: col,
        label: headerTextAt(grid, headerRow, col) || "Column " + columnLetter(col),
        sample: sampleOf(grid, headerRow, col)
      });
    }
    return candidates;
  }

  function listDateCandidates(grid, headerRow) {
    var width = grid[0] ? grid[0].length : 0;
    var candidates = [];
    for (var col = 0; col < width; col++) {
      if (scoreDateColumn(grid, headerRow, col) < 0.5) continue;
      candidates.push({
        index: col,
        label: headerTextAt(grid, headerRow, col) || "Column " + columnLetter(col),
        sample: sampleOf(grid, headerRow, col)
      });
    }
    return candidates;
  }

  function columnLetter(index) {
    var letters = "";
    var n = index + 1;
    while (n > 0) {
      var remainder = (n - 1) % 26;
      letters = String.fromCharCode(65 + remainder) + letters;
      n = Math.floor((n - remainder) / 26);
    }
    return letters;
  }

  function sampleOf(grid, headerRow, col) {
    for (var row = headerRow + 1; row < grid.length; row++) {
      var cell = grid[row][col];
      if (!isBlank(cell)) return cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell);
    }
    return "";
  }

  /* ---- reading rows ---------------------------------------------------- */

  function readRows(grid, mapping) {
    var entries = [];
    var rejected = [];
    var ambiguousCount = 0;

    for (var row = mapping.headerRow + 1; row < grid.length; row++) {
      var rawDate = grid[row][mapping.dateCol];
      var rawValue = grid[row][mapping.valueCol];
      if (isBlank(rawDate) && isBlank(rawValue)) continue;

      var monthResult = parseMonth(rawDate, mapping.dayFirst);
      var amount = parseAmount(rawValue);

      if (monthResult.ambiguous) ambiguousCount++;

      if (!monthResult.month || amount === null) {
        rejected.push({
          line: row + 1,
          date: rawDate instanceof Date ? rawDate.toISOString().slice(0, 10) : String(rawDate || ""),
          value: String(rawValue || ""),
          why: !monthResult.month ? "month not recognized" : "amount not recognized"
        });
        continue;
      }

      entries.push({ month: monthResult.month, value: amount, line: row + 1 });
    }

    return { entries: entries, rejected: rejected, ambiguousCount: ambiguousCount };
  }

  /** Counts how many neighbouring rows advance by exactly one month. */
  function sequenceScore(entries) {
    var steps = 0;
    for (var i = 1; i < entries.length; i++) {
      if (monthsBetween(entries[i - 1].month, entries[i].month) === 1) steps++;
    }
    return entries.length > 1 ? steps / (entries.length - 1) : 0;
  }

  /* ---- cleaning -------------------------------------------------------- */

  function resolveDuplicates(entries, strategy) {
    var grouped = {};
    var order = [];

    entries.forEach(function (entry) {
      if (!grouped[entry.month]) { grouped[entry.month] = []; order.push(entry.month); }
      grouped[entry.month].push(entry.value);
    });

    return order.map(function (month) {
      var values = grouped[month];
      var value;
      if (strategy === "first") value = values[0];
      else if (strategy === "average") value = values.reduce(function (a, b) { return a + b; }, 0) / values.length;
      else value = values[values.length - 1];
      return { month: month, value: value };
    });
  }

  function fillGaps(entries) {
    if (entries.length < 2) return { rows: entries.slice(), filled: 0 };

    var rows = [];
    var filled = 0;

    for (var i = 0; i < entries.length; i++) {
      rows.push({ month: entries[i].month, value: entries[i].value, filled: false });
      if (i === entries.length - 1) break;

      var gap = monthsBetween(entries[i].month, entries[i + 1].month);
      if (gap <= 1) continue;

      var startOrdinal = monthToOrdinal(entries[i].month);
      var step = (entries[i + 1].value - entries[i].value) / gap;
      for (var offset = 1; offset < gap; offset++) {
        rows.push({
          month: ordinalToMonth(startOrdinal + offset),
          value: entries[i].value + step * offset,
          filled: true
        });
        filled++;
      }
    }

    return { rows: rows, filled: filled };
  }

  /* ---- the public step ------------------------------------------------- */

  /**
   * Reads one sheet with an optional mapping override and returns everything
   * the review screen needs: the cleaned rows, what we assumed, and what we
   * want the person to confirm.
   */
  function inspect(sheet, overrides) {
    var options = overrides || {};
    var trimmed = trimGrid(sheet.grid);
    var grid = trimmed.rows || [];

    if (!grid.length) {
      return { ok: false, issues: [{ kind: "empty", severity: "stop" }], rows: [] };
    }

    var detected = detectLayout(grid);
    if (!detected && options.dateCol === undefined) {
      return {
        ok: false,
        grid: grid,
        issues: [{ kind: "no-columns", severity: "stop" }],
        dateCandidates: listDateCandidates(grid, 0),
        valueCandidates: listValueCandidates(grid, 0, -1),
        rows: []
      };
    }

    var mapping = {
      headerRow: options.headerRow !== undefined ? options.headerRow : (detected ? detected.headerRow : 0),
      dateCol: options.dateCol !== undefined ? options.dateCol : detected.dateCol,
      valueCol: options.valueCol !== undefined ? options.valueCol : detected.valueCol,
      dayFirst: !!options.dayFirst
    };

    var read = readRows(grid, mapping);

    // If nobody told us the date order, pick whichever reads as a cleaner run of months.
    var dayFirstWasGuessed = false;
    if (options.dayFirst === undefined && read.ambiguousCount > 0) {
      var alternative = readRows(grid, Object.assign({}, mapping, { dayFirst: true }));
      if (sequenceScore(alternative.entries) > sequenceScore(read.entries) + 0.05) {
        mapping.dayFirst = true;
        read = alternative;
        dayFirstWasGuessed = true;
      }
    }

    var issues = [];
    var entries = read.entries.slice();

    if (!entries.length) {
      issues.push({ kind: "nothing-parsed", severity: "stop", rejected: read.rejected.slice(0, 8) });
      return {
        ok: false, grid: grid, mapping: mapping, issues: issues, rows: [],
        dateCandidates: listDateCandidates(grid, mapping.headerRow),
        valueCandidates: listValueCandidates(grid, mapping.headerRow, mapping.dateCol)
      };
    }

    var wasOutOfOrder = false;
    for (var i = 1; i < entries.length; i++) {
      if (monthToOrdinal(entries[i].month) < monthToOrdinal(entries[i - 1].month)) { wasOutOfOrder = true; break; }
    }
    entries.sort(function (a, b) { return monthToOrdinal(a.month) - monthToOrdinal(b.month); });
    if (wasOutOfOrder) issues.push({ kind: "reordered", severity: "info" });

    var monthsSeen = {};
    var duplicateMonths = [];
    entries.forEach(function (entry) {
      if (monthsSeen[entry.month]) {
        if (duplicateMonths.indexOf(entry.month) === -1) duplicateMonths.push(entry.month);
      }
      monthsSeen[entry.month] = true;
    });

    var deduped = resolveDuplicates(entries, options.duplicates || "last");
    if (duplicateMonths.length) {
      issues.push({
        kind: "duplicates",
        severity: "ask",
        months: duplicateMonths.slice(0, 6),
        count: duplicateMonths.length,
        strategy: options.duplicates || "last"
      });
    }

    var gapResult = fillGaps(deduped);
    if (gapResult.filled) {
      issues.push({ kind: "gaps", severity: "info", count: gapResult.filled });
    }

    if (read.rejected.length) {
      issues.push({ kind: "skipped-rows", severity: "warn", count: read.rejected.length, rejected: read.rejected.slice(0, 8) });
    }

    if (read.ambiguousCount > 0) {
      issues.push({
        kind: "date-order",
        severity: "ask",
        dayFirst: mapping.dayFirst,
        guessed: dayFirstWasGuessed,
        sample: sampleOf(grid, mapping.headerRow, mapping.dateCol)
      });
    }

    if (gapResult.rows.length < MIN_MONTHS_FOR_MODELS) {
      issues.push({ kind: "short-history", severity: "warn", count: gapResult.rows.length, wanted: MIN_MONTHS_FOR_MODELS });
    }

    if (gapResult.rows[gapResult.rows.length - 1].value <= 0) {
      issues.push({ kind: "not-positive", severity: "warn" });
    }

    return {
      ok: true,
      grid: grid,
      mapping: mapping,
      rows: gapResult.rows,
      issues: issues,
      dateCandidates: listDateCandidates(grid, mapping.headerRow),
      valueCandidates: listValueCandidates(grid, mapping.headerRow, mapping.dateCol),
      columnLabel: function (index) { return headerTextAt(grid, mapping.headerRow, index) || "Column " + columnLetter(index); }
    };
  }

  /** Re-runs gap filling and sorting over rows the person edited by hand. */
  function tidy(rows) {
    var clean = rows
      .filter(function (row) { return row && row.month && isFinite(row.value); })
      .sort(function (a, b) { return monthToOrdinal(a.month) - monthToOrdinal(b.month); });
    var deduped = resolveDuplicates(clean, "last");
    return fillGaps(deduped).rows;
  }

  NWF.ingest = {
    inspect: inspect,
    looseGrid: looseGrid,
    readLooseLine: readLooseLine,
    fuzzyMonthFromName: fuzzyMonthFromName,
    tidy: tidy,
    parseAmount: parseAmount,
    parseMonth: parseMonth,
    monthToOrdinal: monthToOrdinal,
    ordinalToMonth: ordinalToMonth,
    monthsBetween: monthsBetween,
    columnLetter: columnLetter,
    MIN_MONTHS_FOR_MODELS: MIN_MONTHS_FOR_MODELS
  };
})(window.NWF = window.NWF || {});
