/**
 * views.js
 *
 * Turns a finished forecast into the words and tables around the chart. All the
 * explaining lives here, so the wording can change without anyone touching the
 * maths.
 */
(function (NWF) {
  "use strict";

  var glyph = function (series, width) { return NWF.chart.dashGlyph(series.dash, series.token, width); };
  var pretty = function (month) { return NWF.chart.prettyMonth(month); };
  var millions = function (amount) { return NWF.chart.niceMoney(amount); };

  function money(amount) {
    return (amount < 0 ? "-$" : "$") + Math.abs(Math.round(amount)).toLocaleString("en-US");
  }

  /** "$1.25M" style, short enough to sit inside a tile. */
  function compactMoney(amount) {
    var absolute = Math.abs(amount);
    if (absolute >= 1e6) return "$" + (amount / 1e6).toFixed(absolute % 1e6 === 0 ? 0 : 2).replace(/\.?0+$/, "") + "M";
    if (absolute >= 1000) return "$" + Math.round(amount / 1000) + "k";
    return "$" + Math.round(amount);
  }

  function percent(fraction, places) {
    return (fraction * 100).toFixed(places === undefined ? 1 : places) + "%";
  }

  /** What a dollar a month becomes over the horizon, used for the sensitivity note. */
  function annuityFactor(annualReturn, months) {
    var rate = Math.pow(1 + annualReturn, 1 / 12) - 1;
    if (!rate) return months;
    return (Math.pow(1 + rate, months) - 1) / rate;
  }

  function endMonth(rows, horizon) {
    return NWF.chart.futureMonths(rows[rows.length - 1].month, horizon)[horizon - 1];
  }

  /* ---- headline tiles -------------------------------------------------- */

  function renderTiles(node, rows, forecast) {
    var finish = endMonth(rows, forecast.horizon);
    var all = NWF.chart.SERIES.map(function (series) { return forecast.endings[series.key]; });

    var plain = [
      ["Net worth today", money(forecast.latest), pretty(rows[rows.length - 1].month) + ", your last entry"],
      [pretty(finish) + " range", millions(Math.min.apply(null, all)) + " to " + millions(Math.max.apply(null, all)),
        "across all five models"]
    ].map(function (tile) {
      return '<div class="tile"><div class="k">' + tile[0] + '</div><div class="v">' + tile[1] +
        '</div><div class="n">' + tile[2] + "</div></div>";
    }).join("");

    var milestones = forecast.simulation.targets.map(function (target, index) {
      var id = "milestone" + index;
      return '<div class="tile"><label class="k" for="' + id + '">Odds of clearing</label>' +
        '<div class="v">' + Math.round(forecast.simulation.chances[index] * 100) + '%</div>' +
        '<div class="n"><input class="mini" id="' + id + '" data-milestone="' + index +
        '" type="text" inputmode="numeric" value="' + compactMoney(target) +
        '" aria-label="Target amount ' + (index + 1) + '"> by ' + pretty(finish) + "</div></div>";
    }).join("");

    node.innerHTML = plain + milestones;
  }

  /* ---- model cards ----------------------------------------------------- */

  var TAGS = {
    trend: "Conservative floor",
    buildUp: "Planning base case",
    simulation: "Probability distribution",
    cagr: "Momentum case",
    logTrend: "Aggressive extrapolation"
  };

  var TITLES = {
    trend: "Linear trend regression",
    buildUp: "Savings and return build up",
    simulation: "Monte Carlo simulation",
    cagr: "Trailing CAGR",
    logTrend: "Log linear trend regression"
  };

  function describe(forecast, rows, settings) {
    var windowStart = pretty(rows[forecast.startIndex].month);
    var simulation = forecast.simulation;

    return {
      trend: "Draws a straight line through your history and keeps going, adding a flat <b>" +
        money(forecast.trend.slope) + " a month</b> with no compounding at all. " +
        "It is always the lowest of the five, which makes it a floor rather than a guess.",

      buildUp: "Takes what you have, grows it at <b>" + settings.annualReturn +
        "% a year</b>, and adds the <b>" + money(forecast.savings) +
        " a month</b> you are saving. This is how a financial planner would do it, and it is the only model here you can steer.",

      simulation: "Runs the build up model " + simulation.paths.toLocaleString() +
        " times with a random return each month, drawn to match your own <b>" + percent(forecast.volatility) +
        " volatility</b>. It answers a better question than what will I have, which is how often does this work out: <b>" +
        Math.round(simulation.chances[0] * 100) + "% of runs clear " + compactMoney(simulation.targets[0]) + "</b>.",

      cagr: "Takes the compound growth rate from " + pretty(rows[forecast.cagrBaseIndex].month) + " to now, <b>" +
        percent(forecast.cagr.annualGrowth) + " a year</b>, and assumes it repeats. Honest about the past, optimistic about the future, and easily thrown off by a small starting balance." +
        (forecast.cagrBaseTooSmall
          ? " <b>This window breaks it.</b> Your starting balance is too small to divide by. Pick a later start month."
          : ""),

      logTrend: "The same idea as CAGR but fitted across every month instead of just the first and last, giving <b>" +
        percent(forecast.logTrend.annualGrowth) + " a year</b>. " +
        "It assumes your percentage growth holds as the balance gets bigger, which fixed dollar saving cannot do, so read it as the ceiling."
    };
  }

  function subtitles(forecast, settings) {
    return {
      trend: "straight line, no compounding",
      buildUp: settings.annualReturn + "% return plus your savings",
      simulation: "median, band is the 10th to 90th percentile",
      cagr: percent(forecast.cagr.annualGrowth) + " a year compounded",
      logTrend: percent(forecast.logTrend.annualGrowth) + " a year compounded"
    };
  }

  function renderCards(node, rows, forecast, settings) {
    var copy = describe(forecast, rows, settings);
    var when = subtitles(forecast, settings);
    var finish = pretty(endMonth(rows, forecast.horizon));

    // Highest forecast at the top, lowest at the bottom, so the column reads
    // like a ladder. Each card carries its own color, so identity never moves.
    var ordered = NWF.chart.SERIES.slice().sort(function (a, b) {
      return forecast.endings[b.key] - forecast.endings[a.key];
    });

    node.innerHTML = ordered.map(function (series) {
      return '<article class="model-card"><h3>' + glyph(series) + TITLES[series.key] +
        '<span class="pill">' + TAGS[series.key] + "</span></h3>" +
        '<div class="amount">' + millions(forecast.endings[series.key]) +
        (series.key === "simulation" ? " median" : "") + "</div>" +
        '<div class="when">' + finish + " &middot; " + when[series.key] + "</div>" +
        "<p>" + copy[series.key] + "</p></article>";
    }).join("");
  }

  /* ---- reading guide and caveats --------------------------------------- */

  function renderGuide(node, rows, forecast, settings) {
    var conservative = [forecast.endings.trend, forecast.endings.buildUp, forecast.endings.simulation];
    var optimistic = [forecast.endings.cagr, forecast.endings.logTrend];
    var finish = pretty(endMonth(rows, forecast.horizon));
    var savings = forecast.savings;

    node.innerHTML =
      "<h3>How to read this</h3>" +

      "<p>Three of these models agree and two do not. Linear trend, build up and Monte Carlo land between <b>" +
      millions(Math.min.apply(null, conservative)) + " and " + millions(Math.max.apply(null, conservative)) +
      "</b>. Trailing CAGR and log linear land between <b>" +
      millions(Math.min.apply(null, optimistic)) + " and " + millions(Math.max.apply(null, optimistic)) + "</b>.</p>" +

      "<p>Here is why they split. The first three treat your balance as a balance. The other two assume the percentage " +
      "you grew in the past keeps repeating, and it cannot. You save a set number of dollars each month, and a set " +
      "number of dollars is a smaller share of a bigger balance every year. Today " + money(savings) + " a month is " +
      percent(savings / forecast.latest) + " of what you have. At $2M it would be " + percent(savings / 2e6) + ".</p>" +

      "<p><b>Plan on the lower three.</b> Treat the top two as what happens if the market is kind.</p>" +

      "<h3>Assumptions worth knowing</h3><ul>" +
      [
        "<b>Every figure ignores inflation.</b> At 2.5% a year, " + millions(forecast.endings.buildUp) + " in " +
        finish + " buys what " + millions(forecast.endings.buildUp / Math.pow(1.025, 5)) + " buys today.",

        "<b>We worked out your savings, you did not tell us.</b> " + money(forecast.derivedSavings) +
        " a month is what it takes to get from " + money(rows[Math.max(0, rows.length - 1 - forecast.savingsWindow)].value) +
        " to " + money(forecast.latest) + " over the last " + forecast.savingsWindow + " months, assuming the invested part earned " +
        percent(forecast.assumedPastReturn, 0) + " a year. It counts saving and debt paydown together. Change it above. " +
        "Another $1,000 a month adds roughly <b>" + millions(1000 * annuityFactor(settings.annualReturn / 100, forecast.horizon)) +
        "</b> over " + forecast.horizonYears + (forecast.horizonYears === 1 ? " year." : " years."),

        "<b>Volatility comes from your own last " + forecast.volatilityWindow + " months</b> (" +
        percent(forecast.volatility) + " a year). The " + settings.annualReturn +
        "% return is an assumption, not a prediction. Changing the window refits the three trend models only.",

        "<b>None of this knows about a job change, a house, a market break or one big bill.</b> " +
        "A single month can move more than a year of trend.",

        "<b>Color is never the only signal.</b> Every line has its own dash pattern, a label at its end, and a row in the table."
      ].map(function (item) { return "<li>" + item + "</li>"; }).join("") +
      "</ul>";
  }

  /* ---- scenario readout ------------------------------------------------ */

  function renderScenario(node, rows, forecast, settings) {
    var schedule = forecast.schedule;
    var total = schedule.reduce(function (sum, value) { return sum + value; }, 0);
    var finish = pretty(endMonth(rows, forecast.horizon));
    var forward = NWF.chart.futureMonths(rows[rows.length - 1].month, forecast.horizon);
    var sentence;

    if (settings.scenario === "ramp") {
      sentence = "<b>Savings ramps up.</b> Starts at " + money(forecast.savings) + " a month and adds " +
        money(settings.rampStep) + " every month after that, reaching <b>" +
        money(schedule[forecast.horizon - 1]) + " a month</b> by " + finish + ". Total saved: " + money(total) + ".";
    } else if (settings.scenario === "downshift") {
      var switchMonth = forward[Math.min(settings.downshiftAt, forecast.horizon - 1)];
      sentence = "<b>Downshift.</b> " + money(forecast.savings) + " a month until " +
        (settings.downshiftAt > 0 ? pretty(forward[settings.downshiftAt - 1]) : "now") + ", then <b>" +
        money(settings.downshiftTo) + " a month</b> from " + pretty(switchMonth) + " on. Total saved: " +
        money(total) + " instead of " + money(forecast.savings * forecast.horizon) + ".";
    } else {
      sentence = "<b>Everything stays the same.</b> " + money(forecast.savings) + " a month for all " +
        forecast.horizon + " months, " + money(total) + " of new saving in total, compounding at " +
        settings.annualReturn + "%.";
    }

    node.innerHTML = sentence + " Result: build up <b>" + millions(forecast.endings.buildUp) +
      "</b>, Monte Carlo median <b>" + millions(forecast.endings.simulation) + "</b>, and a " +
      Math.round(forecast.simulation.chances[0] * 100) + "% chance of clearing " +
      compactMoney(forecast.simulation.targets[0]) + ".";
  }

  /* ---- forecast table -------------------------------------------------- */

  function renderForecastTable(node, rows, forecast, settings) {
    var forward = NWF.chart.futureMonths(rows[rows.length - 1].month, forecast.horizon);
    var columns = [];
    forward.forEach(function (month, index) {
      if (month.slice(5) === "12" || index === forecast.horizon - 1) columns.push(index);
    });

    var scenarioNames = { steady: "everything stays the same", ramp: "savings ramps up", downshift: "downshift" };

    var head = '<tr><th scope="col">Model</th>' + columns.map(function (index) {
      return '<th scope="col">' + pretty(forward[index]) + "</th>";
    }).join("") + "</tr>";

    var rowFor = function (label, values, dim) {
      return '<tr><th scope="row" style="font-weight:400;text-transform:none;letter-spacing:0;font-size:13px;color:var(--' +
        (dim ? "muted" : "ink-2") + ')">' + label + "</th>" +
        columns.map(function (index) { return "<td>" + millions(values[index]) + "</td>"; }).join("") + "</tr>";
    };

    node.innerHTML = "<table><caption>Forecast by model. Window starts " +
      pretty(rows[forecast.startIndex].month) + ". Scenario: " + scenarioNames[settings.scenario] +
      ".</caption><thead>" + head + "</thead><tbody>" +
      NWF.chart.SERIES.map(function (series) {
        return rowFor(TITLES[series.key] + (series.key === "simulation" ? " (median)" : ""), forecast.series[series.key], false);
      }).join("") +
      rowFor("Monte Carlo 10th percentile", forecast.band.low, true) +
      rowFor("Monte Carlo 90th percentile", forecast.band.high, true) +
      '<tr><th scope="row" style="font-weight:400;text-transform:none;letter-spacing:0;font-size:13px;color:var(--muted)">Savings that month</th>' +
      columns.map(function (index) { return "<td>" + money(forecast.schedule[index]) + "</td>"; }).join("") +
      "</tr></tbody></table>";
  }

  /* ---- legend ---------------------------------------------------------- */

  function renderLegend(node, visible) {
    node.innerHTML =
      '<span class="static">' + NWF.chart.dashGlyph("", "--history", 24) + "Your actual net worth</span>" +
      NWF.chart.SERIES.map(function (series) {
        return '<button type="button" data-series="' + series.key + '" aria-pressed="' +
          (visible[series.key] ? "true" : "false") + '">' + glyph(series, 24) + TITLES[series.key] + "</button>";
      }).join("");
  }

  /* ---- the log linear walkthrough -------------------------------------- */

  function renderLogFigures(node, rows, forecast, textNodes) {
    var startIndex = forecast.logClampedAt === null ? forecast.startIndex : forecast.logClampedAt;
    var values = rows.slice(startIndex).map(function (row) { return row.value; });
    if (values.length < 3) { node.innerHTML = ""; return; }

    var logged = values.map(Math.log);
    var n = logged.length;
    var meanX = (n - 1) / 2;
    var meanY = logged.reduce(function (a, b) { return a + b; }, 0) / n;
    var covariance = 0;
    var variance = 0;
    for (var i = 0; i < n; i++) {
      covariance += (i - meanX) * (logged[i] - meanY);
      variance += (i - meanX) * (i - meanX);
    }
    var slope = variance ? covariance / variance : 0;
    var intercept = meanY - slope * meanX;
    var fitted = logged.map(function (unused, index) { return intercept + slope * index; });

    var W = 340, H = 132, left = 38, right = 8, top = 10, bottom = 20;
    var plotW = W - left - right, plotH = H - top - bottom;

    function panel(series, fit, format, label) {
      var lo = Math.min.apply(null, series.concat(fit));
      var hi = Math.max.apply(null, series.concat(fit));
      var pad = (hi - lo) * 0.1 || 1;
      var y = function (value) { return top + plotH * (1 - (value - lo + pad) / (hi - lo + 2 * pad)); };
      var x = function (index) { return left + (plotW * index) / (series.length - 1); };
      var line = function (data) {
        return data.map(function (value, index) {
          return (index ? "L" : "M") + x(index).toFixed(1) + " " + y(value).toFixed(1);
        }).join(" ");
      };

      return '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + label + '">' +
        '<line class="axisline" x1="' + left + '" x2="' + left + '" y1="' + top + '" y2="' + (top + plotH) + '"/>' +
        '<line class="axisline" x1="' + left + '" x2="' + (left + plotW) + '" y1="' + (top + plotH) + '" y2="' + (top + plotH) + '"/>' +
        '<text class="tick" x="' + (left - 6) + '" y="' + (y(hi) + 4).toFixed(1) + '" text-anchor="end" font-size="10">' + format(hi) + "</text>" +
        '<text class="tick" x="' + (left - 6) + '" y="' + (y(lo) + 4).toFixed(1) + '" text-anchor="end" font-size="10">' + format(lo) + "</text>" +
        '<path d="' + line(fit) + '" fill="none" stroke="var(--s5)" stroke-width="2" stroke-dasharray="1 4" stroke-linecap="round"/>' +
        '<path d="' + line(series) + '" fill="none" stroke="var(--history)" stroke-width="1.6"/>' +
        '<text class="tick" x="' + left + '" y="' + (top + plotH + 15) + '" font-size="10">' + pretty(rows[startIndex].month) + "</text>" +
        '<text class="tick" x="' + (left + plotW) + '" y="' + (top + plotH + 15) + '" text-anchor="end" font-size="10">' +
        pretty(rows[rows.length - 1].month) + "</text></svg>";
    }

    node.innerHTML =
      '<figure class="fig" style="margin:0">' +
      panel(values, fitted.map(Math.exp), NWF.chart.shortMoney, "Net worth in dollars with the fitted exponential curve through it") +
      '<figcaption class="cap"><b>1. Dollars.</b> Your net worth as a solid line, against the model\'s fitted curve as a dotted one. Curves are hard to fit directly, so the model does not try.</figcaption></figure>' +
      '<figure class="fig" style="margin:0">' +
      panel(logged, fitted, function (value) { return "ln " + value.toFixed(1); }, "The same net worth after taking logs, with the straight line fit through it") +
      '<figcaption class="cap"><b>2. The same numbers, logged.</b> After taking logs a plain straight line fits, and its slope is the growth rate. <b>What to watch for:</b> if the solid line dips below the straight fit near the right edge, your percentage growth is already slowing and the forecast will run hot.</figcaption></figure>';

    if (textNodes.monthly) textNodes.monthly.textContent = (slope >= 0 ? "+" : "") + ((Math.exp(slope) - 1) * 100).toFixed(2) + "%";
    if (textNodes.annual) textNodes.annual.textContent = percent(Math.exp(slope * 12) - 1);
  }

  NWF.views = {
    renderTiles: renderTiles,
    renderCards: renderCards,
    renderGuide: renderGuide,
    renderScenario: renderScenario,
    renderForecastTable: renderForecastTable,
    renderLegend: renderLegend,
    renderLogFigures: renderLogFigures,
    money: money,
    compactMoney: compactMoney,
    percent: percent,
    TITLES: TITLES
  };
})(window.NWF = window.NWF || {});
