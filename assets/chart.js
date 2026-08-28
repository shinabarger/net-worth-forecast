/**
 * chart.js
 *
 * Draws the history and the five forecasts as one SVG. Color never carries
 * meaning on its own: every series also has its own dash pattern, a label at
 * the end of its line, and a row in the table view.
 */
(function (NWF) {
  "use strict";

  var WIDTH = 920;
  var HEIGHT = 520;
  var MARGIN = { left: 72, right: 120, top: 22, bottom: 38 };
  var PLOT_WIDTH = WIDTH - MARGIN.left - MARGIN.right;
  var PLOT_HEIGHT = HEIGHT - MARGIN.top - MARGIN.bottom;
  var LABEL_GAP = 15;
  var OFF_SCALE_FACTOR = 3;

  var SERIES = [
    { key: "trend", name: "Linear trend", token: "--s1", dash: "" },
    { key: "buildUp", name: "Savings build up", token: "--s2", dash: "7 4" },
    { key: "simulation", name: "Monte Carlo", token: "--s3", dash: "2 3" },
    { key: "cagr", name: "Trailing CAGR", token: "--s4", dash: "11 4 2 4" },
    { key: "logTrend", name: "Log linear trend", token: "--s5", dash: "1 4" }
  ];

  var MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function prettyMonth(month) {
    var parts = month.split("-");
    return MONTH_LABELS[+parts[1] - 1] + " " + parts[0];
  }

  /**
   * Axis labels. Someone with eighty thousand dollars should read "$80k", not
   * "$0.08M", so the unit follows the number rather than the other way round.
   */
  function shortMoney(amount) {
    var absolute = Math.abs(amount);
    var sign = amount < 0 ? "-" : "";
    if (absolute === 0) return "$0";
    if (absolute >= 1e6) return sign + "$" + (absolute / 1e6).toFixed(absolute % 1e6 < 1 ? 0 : 1) + "M";
    if (absolute >= 1000) return sign + "$" + Math.round(absolute / 1000) + "k";
    return sign + "$" + Math.round(absolute);
  }

  /** Headline figures, to three significant digits in whatever unit suits. */
  function niceMoney(amount) {
    var absolute = Math.abs(amount);
    var sign = amount < 0 ? "-" : "";
    if (absolute >= 1e6) return sign + "$" + (absolute / 1e6).toFixed(absolute >= 1e7 ? 1 : 2) + "M";
    if (absolute >= 1e4) return sign + "$" + Math.round(absolute / 1000) + "k";
    if (absolute >= 1000) return sign + "$" + (absolute / 1000).toFixed(1) + "k";
    return sign + "$" + Math.round(absolute);
  }

  function dashGlyph(dash, token, width) {
    var w = width || 22;
    return '<svg viewBox="0 0 ' + w + ' 8" aria-hidden="true"><line x1="1" y1="4" x2="' + (w - 1) +
      '" y2="4" stroke="var(' + token + ')" stroke-width="2.5" stroke-linecap="round"' +
      (dash ? ' stroke-dasharray="' + dash + '"' : "") + "/></svg>";
  }

  function niceStep(range) {
    var rough = range / 6;
    var magnitude = Math.pow(10, Math.floor(Math.log10(rough)));
    var multiple = [1, 2, 2.5, 5, 10].find(function (candidate) { return magnitude * candidate >= rough; });
    return magnitude * multiple;
  }

  function futureMonths(lastMonth, count) {
    var months = [];
    var ordinal = NWF.ingest.monthToOrdinal(lastMonth);
    for (var i = 1; i <= count; i++) months.push(NWF.ingest.ordinalToMonth(ordinal + i));
    return months;
  }

  /**
   * state: { rows, forecast, visible, startIndex }
   * Returns the drawing context the interaction layer needs.
   */
  function render(container, state) {
    var rows = state.rows;
    var forecast = state.forecast;
    var visible = state.visible;

    var historyValues = rows.slice(state.startIndex).map(function (row) { return row.value; });
    var historyMonths = rows.slice(state.startIndex).map(function (row) { return row.month; });
    var forward = futureMonths(rows[rows.length - 1].month, forecast.horizon);
    var allMonths = historyMonths.concat(forward);
    var lastHistoryIndex = historyValues.length - 1;
    var pointCount = historyValues.length + forecast.horizon;

    var shown = SERIES.filter(function (series) { return visible[series.key]; });
    var endings = shown.map(function (series) { return forecast.endings[series.key]; }).sort(function (a, b) { return a - b; });
    var midpoint = endings.length ? endings[Math.floor(endings.length / 2)] : 1;

    var offScale = {};
    shown.forEach(function (series) {
      if (endings.length > 2 && forecast.endings[series.key] > midpoint * OFF_SCALE_FACTOR) {
        offScale[series.key] = true;
      }
    });

    var scaled = historyValues.slice();
    shown.forEach(function (series) {
      if (!offScale[series.key]) scaled = scaled.concat(forecast.series[series.key]);
    });
    if (visible.simulation && !offScale.simulation) {
      scaled = scaled.concat(forecast.band.high, forecast.band.low);
    }

    var dataMin = Math.min.apply(null, scaled);
    var dataMax = Math.max.apply(null, scaled);
    var span = dataMax - dataMin || Math.abs(dataMax) || 1;
    var lower = dataMin - span * 0.06;
    var upper = dataMax + span * 0.08;
    if (dataMin >= 0 && lower < 0) lower = 0;
    var step = niceStep(upper - lower);

    var xAt = function (index) { return MARGIN.left + (PLOT_WIDTH * index) / (pointCount - 1); };
    var yAt = function (value) { return MARGIN.top + PLOT_HEIGHT * (1 - (value - lower) / (upper - lower)); };

    var pathFrom = function (values, offset) {
      return values.map(function (value, index) {
        return (index ? "L" : "M") + xAt(index + offset).toFixed(1) + " " + yAt(value).toFixed(1);
      }).join(" ");
    };

    var svg = '<clipPath id="plotClip"><rect x="' + MARGIN.left + '" y="' + (MARGIN.top - 2) +
      '" width="' + PLOT_WIDTH + '" height="' + (PLOT_HEIGHT + 2) + '"/></clipPath>';

    for (var value = Math.ceil(lower / step) * step; value <= upper + 1; value += step) {
      var gridY = yAt(value).toFixed(1);
      svg += '<line class="gridline" x1="' + MARGIN.left + '" x2="' + (MARGIN.left + PLOT_WIDTH) +
        '" y1="' + gridY + '" y2="' + gridY + '"' + (Math.abs(value) < 1 ? ' stroke="var(--axis)"' : "") + "/>";
      svg += '<text class="tick" x="' + (MARGIN.left - 11) + '" y="' + (yAt(value) + 4).toFixed(1) +
        '" text-anchor="end">' + shortMoney(value) + "</text>";
    }

    var years = allMonths.map(function (month) { return +month.slice(0, 4); });
    var uniqueYears = years.filter(function (year, index) { return years.indexOf(year) === index; });
    var yearStride = uniqueYears.length > 15 ? 2 : 1;

    allMonths.forEach(function (month, index) {
      if (month.slice(5) !== "01") return;
      var year = +month.slice(0, 4);
      if ((year - uniqueYears[0]) % yearStride) return;
      var tickX = xAt(index).toFixed(1);
      svg += '<line class="gridline" x1="' + tickX + '" x2="' + tickX + '" y1="' + MARGIN.top +
        '" y2="' + (MARGIN.top + PLOT_HEIGHT) + '" opacity=".6"/>';
      svg += '<text class="tick" x="' + tickX + '" y="' + (MARGIN.top + PLOT_HEIGHT + 19) +
        '" text-anchor="middle">' + year + "</text>";
    });

    var divideX = xAt(lastHistoryIndex);
    svg += '<line x1="' + divideX.toFixed(1) + '" x2="' + divideX.toFixed(1) + '" y1="' + (MARGIN.top - 7) +
      '" y2="' + (MARGIN.top + PLOT_HEIGHT) + '" stroke="var(--axis)" stroke-dasharray="3 3"/>';
    svg += '<text class="divider-note" x="' + (divideX - 9).toFixed(1) + '" y="' + (MARGIN.top - 10) +
      '" text-anchor="end">Actual</text>';
    svg += '<text class="divider-note" x="' + (divideX + 9).toFixed(1) + '" y="' + (MARGIN.top - 10) + '">Forecast</text>';

    var latest = forecast.latest;

    if (visible.simulation) {
      var upperEdge = [latest].concat(forecast.band.high).map(function (v, i) {
        return xAt(i + lastHistoryIndex).toFixed(1) + "," + yAt(v).toFixed(1);
      });
      var lowerEdge = [latest].concat(forecast.band.low).map(function (v, i) {
        return xAt(i + lastHistoryIndex).toFixed(1) + "," + yAt(v).toFixed(1);
      }).reverse();
      svg += '<polygon points="' + upperEdge.concat(lowerEdge).join(" ") +
        '" fill="var(--band)" clip-path="url(#plotClip)"/>';
      [forecast.band.low, forecast.band.high].forEach(function (edge) {
        svg += '<path d="' + pathFrom([latest].concat(edge), lastHistoryIndex) +
          '" fill="none" stroke="var(--s3)" stroke-width="1" stroke-dasharray="2 4" opacity=".8" clip-path="url(#plotClip)"/>';
      });
    }

    shown.forEach(function (series) {
      svg += '<path d="' + pathFrom([latest].concat(forecast.series[series.key]), lastHistoryIndex) +
        '" fill="none" stroke="var(' + series.token + ')" stroke-width="2.25" stroke-linecap="round" ' +
        'stroke-linejoin="round" clip-path="url(#plotClip)"' +
        (series.dash ? ' stroke-dasharray="' + series.dash + '"' : "") + "/>";
    });

    svg += '<path d="' + pathFrom(historyValues, 0) +
      '" fill="none" stroke="var(--history)" stroke-width="2" stroke-linejoin="round"/>';
    svg += '<circle cx="' + divideX.toFixed(1) + '" cy="' + yAt(latest).toFixed(1) +
      '" r="4" fill="var(--history)" stroke="var(--surface)" stroke-width="2"/>';

    svg += '<line class="axisline" x1="' + MARGIN.left + '" x2="' + MARGIN.left + '" y1="' + MARGIN.top +
      '" y2="' + (MARGIN.top + PLOT_HEIGHT) + '"/>';
    svg += '<line class="axisline" x1="' + MARGIN.left + '" x2="' + (MARGIN.left + PLOT_WIDTH) +
      '" y1="' + (MARGIN.top + PLOT_HEIGHT) + '" y2="' + (MARGIN.top + PLOT_HEIGHT) + '"/>';

    var labels = shown.map(function (series) {
      return {
        y: offScale[series.key] ? MARGIN.top + 2 : yAt(forecast.endings[series.key]),
        text: (offScale[series.key] ? "↑ " : "") + niceMoney(forecast.endings[series.key]),
        dash: series.dash,
        token: series.token
      };
    }).sort(function (a, b) { return a.y - b.y; });

    for (var i = 1; i < labels.length; i++) {
      if (labels[i].y - labels[i - 1].y < LABEL_GAP) labels[i].y = labels[i - 1].y + LABEL_GAP;
    }
    var overflow = labels.length ? Math.max(0, labels[labels.length - 1].y - (MARGIN.top + PLOT_HEIGHT)) : 0;

    labels.forEach(function (label) {
      var y = (label.y - overflow).toFixed(1);
      svg += '<line x1="' + (MARGIN.left + PLOT_WIDTH + 6) + '" x2="' + (MARGIN.left + PLOT_WIDTH + 24) +
        '" y1="' + y + '" y2="' + y + '" stroke="var(' + label.token + ')" stroke-width="2.5" stroke-linecap="round"' +
        (label.dash ? ' stroke-dasharray="' + label.dash + '"' : "") + "/>";
      svg += '<text class="endlabel" x="' + (MARGIN.left + PLOT_WIDTH + 29) + '" y="' +
        (label.y - overflow + 4).toFixed(1) + '">' + label.text + "</text>";
    });

    svg += '<g id="crosshair" style="opacity:0"><line id="crosshairLine" class="axisline" y1="' + MARGIN.top +
      '" y2="' + (MARGIN.top + PLOT_HEIGHT) + '" stroke-dasharray="2 3"/><g id="crosshairDots"></g></g>';
    svg += '<rect id="hitArea" x="' + MARGIN.left + '" y="' + MARGIN.top + '" width="' + PLOT_WIDTH +
      '" height="' + PLOT_HEIGHT + '" fill="transparent"/>';

    var summary = shown.map(function (series) {
      return series.name + " " + niceMoney(forecast.endings[series.key]);
    }).join("; ");

    container.innerHTML = '<svg class="plot" viewBox="0 0 ' + WIDTH + " " + HEIGHT + '" role="img" aria-label="' +
      "Net worth from " + prettyMonth(historyMonths[0]) + " to " + prettyMonth(historyMonths[lastHistoryIndex]) +
      ", ending at " + niceMoney(latest) + ", with forecasts to " + prettyMonth(forward[forward.length - 1]) +
      ". " + summary + '. Exact figures are in the table view.">' + svg + "</svg>";

    return {
      xAt: xAt,
      yAt: yAt,
      months: allMonths,
      historyValues: historyValues,
      lastHistoryIndex: lastHistoryIndex,
      pointCount: pointCount,
      offScale: Object.keys(offScale),
      width: WIDTH,
      height: HEIGHT,
      margin: MARGIN,
      plotWidth: PLOT_WIDTH,
      plotHeight: PLOT_HEIGHT
    };
  }

  NWF.chart = {
    render: render,
    SERIES: SERIES,
    dashGlyph: dashGlyph,
    prettyMonth: prettyMonth,
    niceMoney: niceMoney,
    shortMoney: shortMoney,
    futureMonths: futureMonths
  };
})(window.NWF = window.NWF || {});
