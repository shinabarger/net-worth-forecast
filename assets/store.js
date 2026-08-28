/**
 * store.js
 *
 * Holds the numbers and the settings, keeps a copy on this device so nothing is
 * lost on refresh, and remembers enough history to undo a mistake.
 *
 * Everything stays in the browser. There is no server and no upload.
 */
(function (NWF) {
  "use strict";

  var STORAGE_KEY = "networth.forecast.v1";
  var UNDO_LIMIT = 25;

  var defaults = {
    isDemo: false,
    rows: [],
    settings: {
      startIndex: 0,
      windowPreset: "ten",
      horizonYears: 5,
      annualReturn: 7,
      savings: null,
      scenario: "steady",
      rampStep: 100,
      downshiftTo: 4000,
      downshiftAt: 0,
      milestones: [null, null]
    },
    visible: { trend: true, buildUp: true, simulation: true, cagr: true, logTrend: true },
    remember: true
  };

  var state = clone(defaults);
  var undoStack = [];
  var listeners = [];

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function canStore() {
    try {
      var probe = "__nwf__";
      window.localStorage.setItem(probe, "1");
      window.localStorage.removeItem(probe);
      return true;
    } catch (error) {
      return false;
    }
  }

  function load() {
    if (!canStore()) return false;
    try {
      var saved = window.localStorage.getItem(STORAGE_KEY);
      if (!saved) return false;
      var parsed = JSON.parse(saved);
      if (!parsed || !Array.isArray(parsed.rows) || !parsed.rows.length) return false;
      state.rows = parsed.rows;
      state.settings = Object.assign(clone(defaults.settings), parsed.settings || {});
      state.visible = Object.assign(clone(defaults.visible), parsed.visible || {});
      state.remember = parsed.remember !== false;
      state.isDemo = false;
      return true;
    } catch (error) {
      return false;
    }
  }

  function persist() {
    if (!canStore()) return;
    try {
      if (state.isDemo || !state.remember || !state.rows.length) {
        window.localStorage.removeItem(STORAGE_KEY);
        return;
      }
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
        rows: state.rows,
        settings: state.settings,
        visible: state.visible,
        remember: state.remember,
        savedAt: new Date().toISOString()
      }));
    } catch (error) {
      // A full or locked storage box is not worth interrupting anyone over.
    }
  }

  function subscribe(listener) {
    listeners.push(listener);
  }

  function announce(reason) {
    listeners.forEach(function (listener) { listener(state, reason); });
  }

  function snapshot(label) {
    undoStack.push({ label: label, rows: clone(state.rows) });
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
  }

  function canUndo() {
    return undoStack.length > 0;
  }

  function undo() {
    if (!undoStack.length) return null;
    var previous = undoStack.pop();
    state.rows = previous.rows;
    persist();
    announce("undo");
    return previous.label;
  }

  function setRows(rows, label, isDemo) {
    if (label) snapshot(label);
    state.isDemo = !!isDemo;
    state.rows = rows;
    if (state.settings.startIndex >= rows.length - 1) state.settings.startIndex = 0;
    persist();
    announce("rows");
  }

  function patchSettings(changes) {
    Object.assign(state.settings, changes);
    persist();
    announce("settings");
  }

  function setVisible(key, isVisible) {
    state.visible[key] = isVisible;
    persist();
    announce("visible");
  }

  function setRemember(remember) {
    state.remember = remember;
    persist();
    announce("remember");
  }

  /** Wipes what is on this device and drops back to the example numbers. */
  function clear(demoRows) {
    snapshot("your data");
    state.rows = demoRows ? clone(demoRows) : [];
    state.isDemo = !!demoRows;
    state.settings = clone(defaults.settings);
    try {
      if (canStore()) window.localStorage.removeItem(STORAGE_KEY);
    } catch (error) {
      // Nothing to do if the storage box refuses us.
    }
    announce("cleared");
  }

  NWF.store = {
    state: state,
    defaults: defaults,
    load: load,
    persist: persist,
    subscribe: subscribe,
    announce: announce,
    snapshot: snapshot,
    canUndo: canUndo,
    undo: undo,
    setRows: setRows,
    patchSettings: patchSettings,
    setVisible: setVisible,
    setRemember: setRemember,
    clear: clear,
    canStore: canStore
  };
})(window.NWF = window.NWF || {});
