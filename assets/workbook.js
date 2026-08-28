/**
 * workbook.js
 *
 * Turns an uploaded file into plain grids of cell values. Nothing in here knows
 * what net worth is. It answers one question: what did the person actually type
 * into their spreadsheet, and in which cell.
 *
 * Supports .xlsx and .xlsm by reading the OOXML package directly, plus .csv,
 * .tsv and .txt. Legacy binary .xls is detected and refused with a useful
 * message rather than a stack trace.
 */
(function (NWF) {
  "use strict";

  var MAX_ROWS = 20000;
  var MAX_COLS = 200;

  /* ---- shared helpers ------------------------------------------------- */

  var ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

  function decodeEntities(text) {
    return text.replace(/&(#x?[0-9a-fA-F]+|[a-z]+);/g, function (whole, body) {
      if (body.charAt(0) === "#") {
        var code = body.charAt(1) === "x"
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
        return isFinite(code) ? String.fromCodePoint(code) : whole;
      }
      return Object.prototype.hasOwnProperty.call(ENTITIES, body) ? ENTITIES[body] : whole;
    });
  }

  function columnIndex(ref) {
    var letters = /^[A-Z]+/.exec(ref);
    if (!letters) return -1;
    var index = 0;
    for (var i = 0; i < letters[0].length; i++) {
      index = index * 26 + (letters[0].charCodeAt(i) - 64);
    }
    return index - 1;
  }

  function rowIndex(ref) {
    var digits = /\d+$/.exec(ref);
    return digits ? parseInt(digits[0], 10) - 1 : -1;
  }

  /** Excel stores dates as days since 1899-12-30, with a deliberate 1900 bug. */
  function serialToDate(serial) {
    var whole = Math.floor(serial);
    var ms = Math.round((serial - whole) * 86400) * 1000;
    return new Date(Date.UTC(1899, 11, 30 + whole) + ms);
  }

  function placeCell(grid, row, col, value) {
    if (row < 0 || col < 0 || row >= MAX_ROWS || col >= MAX_COLS) return;
    while (grid.length <= row) grid.push([]);
    grid[row][col] = value;
  }

  function normalizeGrid(grid) {
    var width = grid.reduce(function (widest, row) {
      return Math.max(widest, row ? row.length : 0);
    }, 0);
    return grid.map(function (row) {
      var filled = new Array(width);
      for (var i = 0; i < width; i++) {
        filled[i] = row && row[i] !== undefined && row[i] !== null ? row[i] : "";
      }
      return filled;
    });
  }

  /* ---- delimited text ------------------------------------------------- */

  /**
   * Picks the separator by how consistently it splits lines, not by how often
   * it appears. Counting alone is a trap: "$1,024,515.20" holds two commas that
   * are not separators at all, and a tab separated paste would lose to them
   * every time. Anything copied out of a spreadsheet is tab separated, so a tab
   * on most lines settles it outright.
   */
  function sniffDelimiter(text) {
    var lines = text.split(/\r?\n/).filter(function (line) { return line.trim(); }).slice(0, 60);
    if (!lines.length) return ",";

    var withTabs = lines.filter(function (line) { return line.indexOf("\t") !== -1; }).length;
    if (withTabs >= lines.length * 0.6) return "\t";

    var best = { candidate: ",", score: -1 };

    [",", "\t", ";", "|"].forEach(function (candidate) {
      var counts = lines.map(function (line) { return line.split(candidate).length; });
      var tally = {};
      counts.forEach(function (count) { tally[count] = (tally[count] || 0) + 1; });

      var mode = 0;
      var modeHits = 0;
      Object.keys(tally).forEach(function (count) {
        if (tally[count] > modeHits) { modeHits = tally[count]; mode = +count; }
      });

      if (mode < 2) return;
      var score = (modeHits / lines.length) * 10 + Math.min(mode, 4);
      if (score > best.score) best = { candidate: candidate, score: score };
    });

    return best.score > 0 ? best.candidate : ",";
  }

  /** RFC 4180 style reader: honours quotes, doubled quotes and embedded newlines. */
  function parseDelimited(text, delimiter) {
    var grid = [];
    var row = [];
    var cell = "";
    var quoted = false;

    for (var i = 0; i < text.length; i++) {
      var char = text.charAt(i);

      if (quoted) {
        if (char === '"') {
          if (text.charAt(i + 1) === '"') { cell += '"'; i++; } else { quoted = false; }
        } else {
          cell += char;
        }
        continue;
      }

      if (char === '"') { quoted = true; continue; }
      if (char === delimiter) { row.push(cell); cell = ""; continue; }
      if (char === "\r") continue;
      if (char === "\n") {
        row.push(cell);
        grid.push(row);
        row = [];
        cell = "";
        if (grid.length >= MAX_ROWS) break;
        continue;
      }
      cell += char;
    }

    row.push(cell);
    grid.push(row);
    return normalizeGrid(grid);
  }

  /* ---- OOXML ---------------------------------------------------------- */

  function readXmlFile(files, path) {
    var entry = files[path];
    return entry ? fflate.strFromU8(entry) : "";
  }

  function readSharedStrings(files) {
    var xml = readXmlFile(files, "xl/sharedStrings.xml");
    if (!xml) return [];
    return (xml.match(/<si\b[\s\S]*?<\/si>|<si\b[^>]*\/>/g) || []).map(function (item) {
      var pieces = item.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) || [];
      return pieces.map(function (piece) {
        return decodeEntities(piece.replace(/<[^>]+>/g, ""));
      }).join("");
    });
  }

  var BUILT_IN_DATE_FORMATS = [14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30,
    31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58];

  /** Returns a lookup of style index to "is this cell formatted as a date". */
  function readDateStyles(files) {
    var xml = readXmlFile(files, "xl/styles.xml");
    if (!xml) return [];

    var custom = {};
    (xml.match(/<numFmt\b[^>]*\/>/g) || []).forEach(function (tag) {
      var id = /numFmtId="(\d+)"/.exec(tag);
      var code = /formatCode="([^"]*)"/.exec(tag);
      if (!id || !code) return;
      var text = decodeEntities(code[1]).replace(/\[[^\]]*\]/g, "").replace(/"[^"]*"/g, "");
      custom[id[1]] = /[dy]|m{3,}/i.test(text) && !/^[#0.,%\s]*$/.test(text);
    });

    var block = /<cellXfs\b[\s\S]*?<\/cellXfs>/.exec(xml);
    if (!block) return [];

    return (block[0].match(/<xf\b[^>]*\/?>/g) || []).map(function (tag) {
      var id = /numFmtId="(\d+)"/.exec(tag);
      if (!id) return false;
      var numeric = parseInt(id[1], 10);
      if (BUILT_IN_DATE_FORMATS.indexOf(numeric) !== -1) return true;
      return custom[id[1]] === true;
    });
  }

  function readSheetOrder(files) {
    var workbook = readXmlFile(files, "xl/workbook.xml");
    var rels = readXmlFile(files, "xl/_rels/workbook.xml.rels");

    var targets = {};
    (rels.match(/<Relationship\b[^>]*\/>/g) || []).forEach(function (tag) {
      var id = /Id="([^"]+)"/.exec(tag);
      var target = /Target="([^"]+)"/.exec(tag);
      if (!id || !target) return;
      var path = target[1].replace(/^\/?(xl\/)?/, "");
      targets[id[1]] = "xl/" + path;
    });

    var sheets = (workbook.match(/<sheet\b[^>]*\/?>/g) || []).map(function (tag, position) {
      var name = /name="([^"]*)"/.exec(tag);
      var relation = /r:id="([^"]+)"/.exec(tag);
      var path = relation && targets[relation[1]];
      return {
        name: name ? decodeEntities(name[1]) : "Sheet " + (position + 1),
        path: path || "xl/worksheets/sheet" + (position + 1) + ".xml"
      };
    });

    if (sheets.length) return sheets;

    return Object.keys(files)
      .filter(function (path) { return /^xl\/worksheets\/sheet\d+\.xml$/.test(path); })
      .sort()
      .map(function (path, position) { return { name: "Sheet " + (position + 1), path: path }; });
  }

  function readSheetGrid(xml, strings, dateStyles) {
    var grid = [];
    var cells = xml.match(/<c\b[^>]*(?:\/>|>[\s\S]*?<\/c>)/g) || [];

    cells.forEach(function (cell) {
      var ref = /r="([A-Z]+\d+)"/.exec(cell);
      if (!ref) return;

      var type = /t="([^"]+)"/.exec(cell);
      var style = /s="(\d+)"/.exec(cell);
      var raw = /<v>([\s\S]*?)<\/v>/.exec(cell);
      var inline = /<is>[\s\S]*?<t\b[^>]*>([\s\S]*?)<\/t>[\s\S]*?<\/is>/.exec(cell);
      var kind = type ? type[1] : "n";
      var value = "";

      if (kind === "s" && raw) {
        value = strings[parseInt(raw[1], 10)] || "";
      } else if (kind === "inlineStr") {
        value = inline ? decodeEntities(inline[1]) : "";
      } else if (kind === "str" && raw) {
        value = decodeEntities(raw[1]);
      } else if (kind === "b" && raw) {
        value = raw[1] === "1" ? "TRUE" : "FALSE";
      } else if (kind === "e") {
        value = "";
      } else if (raw) {
        var numeric = parseFloat(raw[1]);
        if (!isFinite(numeric)) {
          value = decodeEntities(raw[1]);
        } else if (style && dateStyles[parseInt(style[1], 10)] && numeric > 0) {
          value = serialToDate(numeric);
        } else {
          value = numeric;
        }
      }

      placeCell(grid, rowIndex(ref[1]), columnIndex(ref[1]), value);
    });

    return normalizeGrid(grid);
  }

  function readOoxml(bytes) {
    if (typeof fflate === "undefined") {
      throw new Error("The spreadsheet reader did not load. Refresh the page and try again.");
    }

    var files = fflate.unzipSync(bytes);
    var strings = readSharedStrings(files);
    var dateStyles = readDateStyles(files);

    var sheets = readSheetOrder(files).map(function (sheet) {
      var xml = readXmlFile(files, sheet.path);
      return { name: sheet.name, grid: xml ? readSheetGrid(xml, strings, dateStyles) : [] };
    });

    return sheets.filter(function (sheet) { return sheet.grid.length > 0; });
  }

  /* ---- entry point ---------------------------------------------------- */

  function looksLikeZip(bytes) {
    return bytes[0] === 0x50 && bytes[1] === 0x4b;
  }

  function looksLikeLegacyExcel(bytes) {
    return bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
  }

  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();

      reader.onerror = function () {
        reject(new Error("That file could not be opened. It may be locked by another program."));
      };

      reader.onload = function () {
        try {
          var bytes = new Uint8Array(reader.result);

          if (looksLikeLegacyExcel(bytes)) {
            throw new Error(
              "That is an older .xls file, which this tool cannot read. " +
              "Open it in your spreadsheet program, choose Save As, and pick .xlsx or .csv."
            );
          }

          if (looksLikeZip(bytes)) {
            var sheets = readOoxml(bytes);
            if (!sheets.length) throw new Error("That workbook has no readable sheets in it.");
            resolve({ name: file.name, sheets: sheets });
            return;
          }

          var text = new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, "");
          if (!text.trim()) throw new Error("That file is empty.");
          var grid = parseDelimited(text, sniffDelimiter(text));
          resolve({ name: file.name, rawText: text, sheets: [{ name: file.name, grid: grid }] });
        } catch (error) {
          reject(error);
        }
      };

      reader.readAsArrayBuffer(file);
    });
  }

  NWF.workbook = {
    readFile: readFile,
    parseDelimited: parseDelimited,
    sniffDelimiter: sniffDelimiter,
    serialToDate: serialToDate
  };
})(window.NWF = window.NWF || {});
