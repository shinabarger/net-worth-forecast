/**
 * models.js
 *
 * The five forecasts. Every function here is pure: give it the same history and
 * the same settings and it returns the same numbers, every time. Nothing in
 * this file touches the DOM.
 */
(function (NWF) {
  "use strict";

  var DEFAULT_HORIZON_YEARS = 5;
  var HORIZON_CHOICES = [1, 2, 3, 5, 7, 10];
  var ASSUMED_PAST_RETURN = 0.10; // used only to separate saving from market gains
  var SAVINGS_WINDOW = 36;
  var VOLATILITY_WINDOW = 60;
  var FALLBACK_VOLATILITY = 0.143;
  var PATHS = 10000;
  var SEED = 20260827;

  /* ---- small statistics ------------------------------------------------ */

  function leastSquares(values) {
    var n = values.length;
    var meanX = (n - 1) / 2;
    var meanY = values.reduce(function (sum, value) { return sum + value; }, 0) / n;

    var covariance = 0;
    var variance = 0;
    for (var i = 0; i < n; i++) {
      covariance += (i - meanX) * (values[i] - meanY);
      variance += (i - meanX) * (i - meanX);
    }

    var slope = variance ? covariance / variance : 0;
    var intercept = meanY - slope * meanX;

    var residual = 0;
    var total = 0;
    for (var j = 0; j < n; j++) {
      residual += Math.pow(values[j] - (intercept + slope * j), 2);
      total += Math.pow(values[j] - meanY, 2);
    }

    return { slope: slope, intercept: intercept, rSquared: total ? 1 - residual / total : 0 };
  }

  function monthlyRate(annualRate) {
    return Math.pow(1 + annualRate, 1 / 12) - 1;
  }

  /** Deterministic pseudo-random numbers, so two runs never disagree. */
  function randomStream(seed) {
    var state = seed | 0;
    return function () {
      state = (state + 0x6d2b79f5) | 0;
      var t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ---- estimated inputs ------------------------------------------------ */

  /**
   * Solves for the flat monthly contribution that would carry the balance from
   * the start of the window to today, once market growth is credited. Captures
   * saving and debt paydown together, because both lift net worth.
   */
  function impliedSavings(values, annualReturn) {
    if (values.length < 2) return 0;

    var steps = values.length - 1;
    var rate = monthlyRate(annualReturn);
    var low = -50000;
    var high = 200000;

    for (var attempt = 0; attempt < 90; attempt++) {
      var guess = (low + high) / 2;
      var balance = values[0];
      for (var step = 0; step < steps; step++) balance = balance * (1 + rate) + guess;
      if (balance < values[values.length - 1]) low = guess; else high = guess;
    }

    return Math.max(0, (low + high) / 2);
  }

  function measuredVolatility(history, savings) {
    var start = Math.max(1, history.length - VOLATILITY_WINDOW);
    var returns = [];

    for (var i = start; i < history.length; i++) {
      if (history[i - 1] > 0) {
        returns.push((history[i] - history[i - 1] - savings) / history[i - 1]);
      }
    }

    if (returns.length < 12) return FALLBACK_VOLATILITY;

    var mean = returns.reduce(function (sum, value) { return sum + value; }, 0) / returns.length;
    var variance = returns.reduce(function (sum, value) { return sum + Math.pow(value - mean, 2); }, 0) / (returns.length - 1);
    return Math.sqrt(variance) * Math.sqrt(12);
  }

  /* ---- savings schedules ----------------------------------------------- */

  function buildSchedule(settings, base, horizon) {
    var schedule = [];

    for (var month = 1; month <= horizon; month++) {
      if (settings.scenario === "ramp") {
        schedule.push(base + settings.rampStep * (month - 1));
      } else if (settings.scenario === "downshift") {
        schedule.push(month > settings.downshiftAt ? settings.downshiftTo : base);
      } else {
        schedule.push(base);
      }
    }

    return schedule;
  }

  /* ---- the models ------------------------------------------------------ */

  function linearTrend(windowValues, latest, horizon) {
    var fit = leastSquares(windowValues);
    var series = [];
    for (var month = 1; month <= horizon; month++) series.push(latest + fit.slope * month);
    return { series: series, slope: fit.slope, rSquared: fit.rSquared };
  }

  function logLinearTrend(positiveValues, latest, horizon) {
    var fit = leastSquares(positiveValues.map(Math.log));
    var series = [];
    for (var month = 1; month <= horizon; month++) series.push(latest * Math.exp(fit.slope * month));
    return {
      series: series,
      monthlyGrowth: Math.exp(fit.slope) - 1,
      annualGrowth: Math.exp(fit.slope * 12) - 1,
      rSquared: fit.rSquared,
      months: positiveValues.length
    };
  }

  function compoundGrowth(base, latest, monthsElapsed, horizon) {
    var annual = Math.pow(latest / base, 12 / monthsElapsed) - 1;
    var perMonth = Math.pow(1 + annual, 1 / 12) - 1;
    var series = [];
    for (var month = 1; month <= horizon; month++) series.push(latest * Math.pow(1 + perMonth, month));
    return { series: series, annualGrowth: annual, base: base, years: monthsElapsed / 12 };
  }

  function savingsBuildUp(latest, schedule, annualReturn) {
    var rate = monthlyRate(annualReturn);
    var balance = latest;
    return schedule.map(function (contribution) {
      balance = balance * (1 + rate) + contribution;
      return balance;
    });
  }

  /** Snaps to 1, 2, 2.5 or 5 times a power of ten. */
  function niceStep(rough) {
    var magnitude = Math.pow(10, Math.floor(Math.log10(rough)));
    var multiple = [1, 2, 2.5, 5, 10].find(function (candidate) { return magnitude * candidate >= rough; });
    return magnitude * multiple;
  }



  function monteCarlo(latest, schedule, annualReturn, annualVolatility, milestones, horizon) {
    var monthlyVolatility = annualVolatility / Math.sqrt(12);
    var drift = Math.log(1 + annualReturn) / 12 - 0.5 * monthlyVolatility * monthlyVolatility;
    var nextRandom = randomStream(SEED);

    var balances = new Float64Array(PATHS).fill(latest);
    var column = new Float64Array(PATHS);
    var low = [];
    var median = [];
    var high = [];

    for (var month = 0; month < horizon; month++) {
      for (var path = 0; path < PATHS; path += 2) {
        var uniform = Math.max(nextRandom(), 1e-12);
        var radius = Math.sqrt(-2 * Math.log(uniform));
        var angle = 2 * Math.PI * nextRandom();

        balances[path] = balances[path] * Math.exp(drift + monthlyVolatility * radius * Math.cos(angle)) + schedule[month];
        if (path + 1 < PATHS) {
          balances[path + 1] = balances[path + 1] * Math.exp(drift + monthlyVolatility * radius * Math.sin(angle)) + schedule[month];
        }
      }

      column.set(balances);
      column.sort();
      low.push(column[Math.floor(PATHS * 0.1)]);
      median.push(column[Math.floor(PATHS * 0.5)]);
      high.push(column[Math.floor(PATHS * 0.9)]);
    }

    column.set(balances);
    column.sort();

    function shareAtLeast(threshold) {
      var count = 0;
      for (var i = 0; i < PATHS; i++) if (column[i] >= threshold) count++;
      return count / PATHS;
    }

    // Read the targets off the simulation itself rather than off round numbers.
    // Taking the 35th and 75th percentile means the pair always lands near
    // "likely" and "a stretch", whether the balance is $80k or $8M.
    var lowRaw = column[Math.floor(PATHS * 0.35)];
    var highRaw = column[Math.floor(PATHS * 0.75)];

    // Round against the width of the distribution, not the size of the number.
    // A tight spread needs a fine step or both targets land on the same figure.
    var rounding = niceStep(Math.max((highRaw - lowRaw) / 3, Math.abs(lowRaw) / 200, 1));
    var likely = Math.round(lowRaw / rounding) * rounding;
    var stretch = Math.round(highRaw / rounding) * rounding;
    if (stretch <= likely) stretch = likely + rounding;

    var targets = [
      milestones && milestones[0] ? milestones[0] : likely,
      milestones && milestones[1] ? milestones[1] : stretch
    ];

    return {
      series: median,
      low: low,
      high: high,
      paths: PATHS,
      targets: targets,
      chances: targets.map(shareAtLeast),
      chanceOfLosingGround: 1 - shareAtLeast(latest)
    };
  }

  /* ---- orchestration --------------------------------------------------- */

  /**
   * history: array of numbers, one per consecutive month, oldest first.
   * settings: { startIndex, annualReturn, savings, scenario, rampStep,
   *             downshiftTo, downshiftAt }
   */
  function run(history, settings) {
    var years = HORIZON_CHOICES.indexOf(settings.horizonYears) === -1
      ? DEFAULT_HORIZON_YEARS
      : settings.horizonYears;
    var horizon = years * 12;
    var annualReturn = settings.annualReturn / 100;
    var latest = history[history.length - 1];
    var startIndex = Math.min(Math.max(settings.startIndex || 0, 0), history.length - 2);
    var windowValues = history.slice(startIndex);

    var firstPositive = history.findIndex(function (value) { return value > 0; });
    var logStart = Math.max(startIndex, firstPositive === -1 ? history.length - 1 : firstPositive);
    var positiveValues = history.slice(logStart);

    var derivedSavings = Math.round(
      impliedSavings(history.slice(Math.max(0, history.length - 1 - SAVINGS_WINDOW)), ASSUMED_PAST_RETURN) / 250
    ) * 250;

    var savings = settings.savings === null || settings.savings === undefined ? derivedSavings : settings.savings;
    var schedule = buildSchedule(settings, savings, horizon);
    var volatility = measuredVolatility(history, savings);

    var trend = linearTrend(windowValues, latest, horizon);
    var logTrend = positiveValues.length >= 3
      ? logLinearTrend(positiveValues, latest, horizon)
      : { series: new Array(horizon).fill(latest), monthlyGrowth: 0, annualGrowth: 0, rSquared: 0, months: 0 };
    var cagr = compoundGrowth(history[logStart], latest, history.length - 1 - logStart, horizon);
    var buildUp = savingsBuildUp(latest, schedule, annualReturn);
    var simulation = monteCarlo(latest, schedule, annualReturn, volatility, settings.milestones, horizon);

    var series = {
      trend: trend.series,
      buildUp: buildUp,
      simulation: simulation.series,
      cagr: cagr.series,
      logTrend: logTrend.series
    };

    var endings = {};
    Object.keys(series).forEach(function (key) { endings[key] = series[key][horizon - 1]; });

    return {
      horizon: horizon,
      horizonYears: years,
      latest: latest,
      startIndex: startIndex,
      windowMonths: windowValues.length,
      series: series,
      endings: endings,
      band: { low: simulation.low, high: simulation.high },
      schedule: schedule,
      savings: savings,
      derivedSavings: derivedSavings,
      volatility: volatility,
      trend: trend,
      logTrend: logTrend,
      cagr: cagr,
      simulation: simulation,
      cagrBaseIndex: logStart,
      logClampedAt: logStart > startIndex ? logStart : null,
      cagrBaseTooSmall: history[logStart] < latest * 0.1,
      savingsWindow: SAVINGS_WINDOW,
      volatilityWindow: VOLATILITY_WINDOW,
      assumedPastReturn: ASSUMED_PAST_RETURN
    };
  }

  NWF.models = {
    run: run,
    HORIZON_CHOICES: HORIZON_CHOICES,
    DEFAULT_HORIZON_YEARS: DEFAULT_HORIZON_YEARS,
    SAVINGS_WINDOW: SAVINGS_WINDOW,
    VOLATILITY_WINDOW: VOLATILITY_WINDOW,
    ASSUMED_PAST_RETURN: ASSUMED_PAST_RETURN
  };
})(window.NWF = window.NWF || {});
