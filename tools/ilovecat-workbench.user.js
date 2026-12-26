// ==UserScript==
// @name         喵喵的逆袭 · 数据导出与策略执行
// @namespace    https://github.com/ZeroJehovah/ilovecat-battle-sim
// @version      0.11.1
// @description  按范围只读导出战斗数据与 JS，并从在线索引或本地文件选择策略操作战斗页面
// @match        https://api.ilovecat520.me/*
// @updateURL    https://raw.githubusercontent.com/ZeroJehovah/ilovecat-battle-sim/main/tools/ilovecat-workbench.user.js
// @downloadURL  https://raw.githubusercontent.com/ZeroJehovah/ilovecat-battle-sim/main/tools/ilovecat-workbench.user.js
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        unsafeWindow
// @connect      github.com
// @connect      raw.githubusercontent.com
// @run-at       document-idle
// ==/UserScript==

(() => {
  "use strict";

  const STRATEGY_FORMAT = "ilovecat-battle-strategy";
  const EXPORT_FORMAT = "ilovecat-game-export";
  const USERSCRIPT_VERSION = "0.11.1";
  const STRATEGY_INDEX_URL = "https://github.com/ZeroJehovah/ilovecat-battle-sim-docs/raw/main/strategies/index.json";
  const ONLINE_STRATEGY_STORAGE_KEY = "ilovecat-online-strategies-v1";
  const ACTION_GAP_MS = 250;
  const LOOP_MS = 100;
  const BATTLE_START_TIMEOUT_MS = 20000;
  const CANNON_READY = 1;
  const BATTLE_SPEED_KEY = "snowapi-cat-battle-speed";
  const AUTO_SPEED_BASE_EXIT_SECONDS = 5;
  const AUTO_SPEED_MAX_EXTRA_EXIT_SECONDS = 6;
  const AUTO_SPEED_ENTER_LEAD_SECONDS = 4;
  const AUTO_SPEED_STUCK_MS = 1800;
  const AUTO_EXECUTE_TIMEOUT_MS = 10 * 60 * 1000;
  const REVIEW_FORMAT = "ilovecat-battle-review";
  const REVIEW_VERSION = 1;
  const REVIEW_STORAGE_KEY = "ilovecat-battle-review-last-v1";
  const ITEM_NAMES = {
    start_coins: "開場金幣",
    fast_coins: "加速補給",
    strong_base: "主堡加固",
    cannon_ready: "貓爪砲預熱",
    rally: "全軍振奮",
  };
  /*
   * Lucide "refresh-cw" icon (filter refresh and validation retry): https://lucide.dev/icons/refresh-cw
   * Copyright (c) 2026 Lucide Icons and Contributors
   * ISC License
   * Permission to use, copy, modify, and/or distribute this software for any
   * purpose with or without fee is hereby granted, provided that the above
   * copyright notice and this permission notice appear in all copies.
   * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
   * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
   * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
   * ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
   * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
   * ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
   * OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
   */
  const REFRESH_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>';

  const pageWindow = typeof unsafeWindow === "undefined" ? window : unsafeWindow;
  const pageDocument = pageWindow.document;
  let executor = null;
  let busy = false;
  let speedRestoreToken = 0;
  let stageOptions = null;
  let stageOptionsPromise = null;
  let activeStrategyText = "";
  let activeStrategyCats = new Map();
  let currentTab = "export";
  let selectedOnlineStrategyId = "";
  let selectedOnlineStageId = "";
  let onlineStrategyIndex = null;
  let onlineStrategyCache = null;
  let onlineStrategyCacheLoadPromise = null;
  let onlineStrategyPullPromise = null;
  let onlineStrategyCheckPromise = null;
  let onlineStrategyCheckToken = 0;
  let strategyExpiryTimer = null;
  let hiddenWorkbench = null;
  let autoExecution = null;
  let reviewCapture = null;
  let cachedReviewPackage = null;
  let reviewRequestSeq = 0;

  pageWindow.__ilovecatWorkbenchV1?.destroy?.();

  const ui = createUi();
  wireUi();
  installReviewTap();
  registerMenuCommands();
  pageWindow.__ilovecatWorkbenchV1 = {
    destroy() {
      detachReviewTap();
      unregisterMenuCommands();
      onlineStrategyCheckToken++;
      if (strategyExpiryTimer) clearTimeout(strategyExpiryTimer);
      strategyExpiryTimer = null;
      cancelAutoExecution("", false);
      stopExecutor("", false);
      restoreWorkbench();
      speedRestoreToken++;
      ui.host.remove();
      delete pageWindow.__ilovecatWorkbenchV1;
    },
  };

  function createUi() {
    const host = document.createElement("div");
    host.id = "ilovecat-workbench-host";
    document.documentElement.append(host);
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; }
        button, textarea, input, select { font: inherit; }
        .launcher {
          position: fixed; right: 14px; top: 76px; z-index: 2147483647;
          width: 46px; height: 46px; border-radius: 15px; border: 1px solid #5b4a32;
          display: grid; place-items: center; padding: 6px;
          background: #f7e8c7; cursor: pointer;
          box-shadow: 0 8px 30px rgba(0,0,0,.35);
        }
        .launcher svg { display: block; width: 30px; height: 30px; }
        .panel {
          position: fixed; right: 14px; top: 132px; z-index: 2147483647;
          width: min(520px, calc(100vw - 28px)); max-height: min(760px, calc(100vh - 150px));
          overflow: auto; border: 1px solid #6b573b; border-radius: 16px;
          background: #171c24; color: #f7ead0; padding: 14px;
          box-shadow: 0 18px 60px rgba(0,0,0,.5); font-family: system-ui, sans-serif;
        }
        .panel[hidden], .view[hidden], .launcher[hidden] { display: none !important; }
        .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .title { font-size: 16px; font-weight: 750; }
        .version { margin-left: 3px; color: #b9ad98; font-size: 12px; font-weight: 600; }
        .muted { color: #b9ad98; font-size: 12px; line-height: 1.55; }
        .tabs { display: flex; gap: 7px; margin: 12px 0; }
        .tabs button, .actions button, .close {
          border: 1px solid #5e513d; border-radius: 9px; background: #282f3a;
          color: #f7ead0; padding: 7px 10px; cursor: pointer;
        }
        .tabs button.active { background: #d28a28; border-color: #f0b95c; color: #1e160b; font-weight: 700; }
        .actions button.primary { background: #d28a28; border-color: #f0b95c; color: #1e160b; font-weight: 700; }
        .actions button.danger { background: #7f2d2d; border-color: #b44; }
        button:disabled { opacity: .45; cursor: wait; }
        .actions { display: flex; flex-wrap: wrap; gap: 7px; margin: 10px 0; }
        .status {
          min-height: 42px; margin: 9px 0 0; padding: 9px 10px; border-radius: 9px;
          background: #10141a; border: 1px solid #313946; white-space: pre-wrap;
          font: 12px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace;
        }
        .status.error { color: #ffaaa4; border-color: #733; }
        .status.ok { color: #b8e7c0; border-color: #355e3a; }
        label.check { display: flex; align-items: center; gap: 7px; margin: 10px 0; font-size: 13px; }
        textarea {
          width: 100%; min-height: 245px; resize: vertical; border-radius: 10px;
          border: 1px solid #4e5866; background: #0e1218; color: #e8eef6;
          padding: 10px; font: 12px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace;
        }
        input[type="file"][hidden] { display: none !important; }
        .strategy-source {
          display: flex; flex-direction: column; gap: 8px; margin: 10px 0;
          padding: 10px; border: 1px solid #3e4857; border-radius: 11px;
          background: #11161d;
        }
        .strategy-source-head {
          display: flex; align-items: center; justify-content: space-between; gap: 10px;
        }
        .strategy-source-title { color: #f0b95c; font-size: 13px; font-weight: 700; }
        .online-stage-filters { display: flex; flex-wrap: wrap; gap: 6px; }
        .online-stage-filters.loading {
          min-height: 28px; justify-content: center; align-items: center;
        }
        .online-stage-filters.loading .online-stage-empty { text-align: center; }
        .online-stage-filter, .refresh-strategies {
          border: 1px solid #4d5868; border-radius: 999px; background: #171e27;
          color: #d8cdb9; padding: 3px 9px; cursor: pointer; font-size: 11px;
          line-height: 18px; min-height: 26px;
        }
        .refresh-strategies {
          flex: 0 0 30px; display: grid; place-items: center;
          width: 30px; height: 26px; padding: 3px;
        }
        .refresh-strategies svg { display: block; }
        .online-stage-filter.selected {
          border-color: #f0b95c; background: #3a2c18; color: #ffe0a3;
          font-weight: 700;
        }
        .online-stage-empty { color: #b9ad98; font-size: 11px; }
        .online-strategy-notice { color: #b9ad98; font-size: 11px; line-height: 1.55; }
        .online-strategy-notice.update { color: #ffe0a3; }
        .online-strategy-notice.error { color: #ff9d9d; }
        .online-strategies {
          display: flex; flex-direction: column; gap: 7px; max-height: 250px;
          overflow: auto; padding-right: 2px;
        }
        .online-strategies.loading .online-strategy-empty { text-align: center; }
        .online-strategy {
          width: 100%; display: flex; flex-direction: column; gap: 5px;
          padding: 9px 10px; border: 1px solid #3e4857; border-radius: 9px;
          background: #171e27; color: #f7ead0; text-align: left; cursor: pointer;
        }
        .online-strategy:hover { border-color: #8b744e; background: #1c2530; }
        .online-strategy.selected {
          border-color: #f0b95c; box-shadow: inset 3px 0 0 #d28a28;
          background: #24251f;
        }
        .online-strategy-title-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        .online-strategy-title { font-size: 13px; font-weight: 700; }
        .online-strategy-tag {
          padding: 1px 6px; border: 1px solid #6d5c3e; border-radius: 999px;
          color: #e7c98f; font-size: 10px; line-height: 16px;
        }
        .online-strategy-details {
          display: flex; flex-direction: column; gap: 4px; padding-top: 5px;
          border-top: 1px solid #4b402d;
        }
        .online-strategy-meta { color: #b9ad98; font-size: 11px; line-height: 1.45; }
        .online-strategy-team { display: flex; flex-wrap: wrap; gap: 0 8px; }
        .online-strategy-description { color: #d8cdb9; font-size: 11px; line-height: 1.55; }
        .online-strategy-empty {
          padding: 9px 10px; border: 1px dashed #3e4857; border-radius: 9px;
          color: #b9ad98; font-size: 11px; line-height: 1.55;
        }
        .local-strategy { display: flex; align-items: center; gap: 8px; min-height: 30px; }
        .local-strategy .load-strategy {
          flex: 0 0 auto; border: 1px solid #5e513d; border-radius: 9px;
          background: #282f3a; color: #f7ead0; padding: 6px 9px; cursor: pointer;
        }
        .strategy-origin {
          min-width: 0; color: #e7c98f; font-size: 11px; line-height: 1.4;
          overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        }
        .local-file-status.error { color: #ffaaa4; }
        .execution-panel {
          margin-top: 10px; padding: 10px; border: 1px solid #3e4857;
          border-radius: 11px; background: #11161d;
        }
        .execution-panel[hidden] { display: none !important; }
        .warning { color: #f4ca7c; }
        .scope-card {
          display: flex; flex-direction: column; gap: 6px;
          margin: 10px 0; padding: 10px; border: 1px solid #3e4857;
          border-radius: 11px; background: #11161d;
        }
        .scope-card label.check {
          min-height: 32px; margin: 0; padding: 0;
          font-size: 12px; line-height: 18px;
        }
        .scope-card label.radio { line-height: 18px; }
        .scope-card input[type="checkbox"],
        .scope-card input[type="radio"] {
          flex: 0 0 auto; width: 14px; height: 14px; margin: 0;
          position: relative; top: -1px; accent-color: #d28a28;
        }
        .stage-choices { display: flex; flex-direction: column; gap: 6px; margin: 0; }
        .stage-option, .daily-stage-row {
          display: flex; align-items: center; gap: 7px; min-height: 32px; padding: 0;
          border-radius: 6px; font-size: 12px; line-height: 18px;
        }
        .stage-option { cursor: pointer; }
        .daily-stage-row { gap: 10px; white-space: nowrap; }
        .daily-difficulties { display: flex; align-items: center; gap: 8px; }
        .daily-difficulty {
          display: flex; align-items: center; gap: 4px; line-height: 18px; cursor: pointer;
        }
        .stage-kind { color: #f0b95c; font-weight: 700; }
        .fixed-stages {
          display: flex; align-items: center; gap: 8px; min-height: 32px; margin: 0;
          padding: 0; color: #e7c98f; font-size: 12px; font-weight: 700; line-height: 18px;
        }
        .fixed-stage-label {
          display: flex; align-items: center; gap: 7px; white-space: nowrap; cursor: pointer;
        }
        .fixed-stage-input {
          flex: 1; min-width: 0; height: 30px; border: 1px solid #4e5866; border-radius: 7px;
          background: #0e1218; color: #e8eef6; padding: 4px 8px;
          font-size: 12px; line-height: 20px;
        }
        .js-scope-row {
          display: flex; align-items: center; gap: 10px; min-height: 32px; margin: 0;
          padding: 0; color: #e7c98f; font-size: 12px; font-weight: 700;
          line-height: 18px; white-space: nowrap;
        }
        .js-scope-row label.check {
          min-height: 0; margin: 0; padding: 0;
          color: #f7ead0; font-weight: 400;
        }
        .execute-options { display: flex; align-items: center; gap: 18px; margin: 10px 0; white-space: nowrap; }
        .execute-options label.check { margin: 0; }
        .speed-option { display: flex; align-items: center; gap: 7px; font-size: 13px; }
        .speed-option select {
          border: 1px solid #5e513d; border-radius: 8px; background: #282f3a;
          color: #f7ead0; padding: 5px 7px; cursor: pointer;
        }
        .item-warning {
          margin: 8px 0 0; padding: 8px 10px; border-radius: 8px;
          border: 1px solid #8a4b2a; background: #2a1b14; color: #ffc38a;
          font-size: 12px; line-height: 1.5;
        }
        .item-warning[hidden] { display: none !important; }
        .strategy-summary {
          margin-top: 10px; padding: 8px 10px; border: 1px solid #313946;
          border-radius: 9px; background: #10141a; color: #f7ead0;
          font: 12px/1.65 ui-monospace, SFMono-Regular, Consolas, monospace;
        }
        .strategy-summary-row { display: flex; gap: 4px; min-height: 20px; }
        .strategy-summary-label, .strategy-summary-value { color: #f7ead0; }
        .strategy-summary-value { min-width: 0; overflow-wrap: anywhere; }
        .strategy-summary-team { flex: 1; }
        .strategy-cat-name { color: #f7ead0; }
        .strategy-cat-name.tier-c { color: #b9c1cc; }
        .strategy-cat-name.tier-b { color: #68c7ff; font-weight: 700; }
        .strategy-cat-name.tier-a { color: #d69bff; font-weight: 700; }
        .strategy-cat-name.tier-s { color: #ffbf47; font-weight: 700; }
        .strategy-cat-level { color: #f7ead0; }
        .validation-line { display: block; }
        .validation-line.success { color: #b8e7c0; }
        .validation-line.warning { color: #f4ca7c; }
        .validation-line.error { color: #ffaaa4; }
        .validation-retry-row { display: flex; justify-content: flex-end; margin-top: 6px; }
        .retry-validation {
          display: grid; place-items: center; width: 29px; height: 27px; padding: 3px;
          border: 1px solid #5e513d; border-radius: 8px; background: #282f3a;
          color: #f7ead0; cursor: pointer;
        }
        .retry-validation svg { display: block; width: 17px; height: 17px; }
        .copy-fallback[hidden] { display: none !important; }
        .copy-fallback { margin-top: 10px; }
        .copy-fallback textarea { min-height: 150px; }
      </style>
      <!-- Cat face icon: https://github.com/jdecked/twemoji/blob/main/assets/svg/1f431.svg, © Twitter, Inc and other contributors, CC-BY 4.0. -->
      <button class="launcher" title="喵喵的逆袭工具" aria-label="打开喵喵的逆袭工具">
        <svg viewBox="0 0 36 36" aria-hidden="true">
          <path fill="#FFCC4D" d="M32.348 13.999s3.445-8.812 1.651-11.998c-.604-1.073-8 1.998-10.723 5.442 0 0-2.586-.86-5.276-.86s-5.276.86-5.276.86C10.001 3.999 2.605.928 2.001 2.001.207 5.187 3.652 13.999 3.652 13.999c-.897 1.722-1.233 4.345-1.555 7.16-.354 3.086.35 5.546.658 6.089.35.617 2.123 2.605 4.484 4.306 3.587 2.583 8.967 3.445 10.761 3.445s7.174-.861 10.761-3.445c2.361-1.701 4.134-3.689 4.484-4.306.308-.543 1.012-3.003.659-6.089-.324-2.814-.659-5.438-1.556-7.16z"/>
          <path fill="#F18F26" d="M2.359 2.971c.2-.599 5.348 2.173 6.518 5.404 0 0-3.808 2.624-4.528 4.624 0 0-2.99-7.028-1.99-10.028z"/>
          <path fill="#FFCC4D" d="M5.98 7.261c0-1.414 5.457 2.733 4.457 3.733s-1.255.72-2.255 1.72S5.98 8.261 5.98 7.261z"/>
          <path fill="#F18F26" d="M33.641 2.971c-.2-.599-5.348 2.173-6.518 5.404 0 0 3.808 2.624 4.528 4.624 0 0 2.99-7.028 1.99-10.028z"/>
          <path fill="#FFCC4D" d="M30.02 7.261c0-1.414-5.457 2.733-4.457 3.733s1.255.72 2.255 1.72 2.202-4.453 2.202-5.453z"/>
          <path fill="#292F33" d="M14.001 20.001c0 1.105-.896 1.999-2 1.999s-2-.894-2-1.999c0-1.104.896-1.999 2-1.999s2 .896 2 1.999zm11.998 0c0 1.105-.896 1.999-2 1.999-1.105 0-2-.894-2-1.999 0-1.104.895-1.999 2-1.999s2 .896 2 1.999z"/>
          <path fill="#FEE7B8" d="M2.201 30.458c-.148 0-.294-.065-.393-.19-.171-.217-.134-.531.083-.702.162-.127 4.02-3.12 10.648-2.605.275.021.481.261.46.536-.021.275-.257.501-.537.46-6.233-.474-9.915 2.366-9.951 2.395-.093.07-.202.106-.31.106zm8.868-4.663c-.049 0-.1-.007-.149-.022-4.79-1.497-8.737-.347-8.777-.336-.265.081-.543-.07-.623-.335-.079-.265.071-.543.335-.622.173-.052 4.286-1.247 9.362.338.264.083.411.363.328.627-.066.213-.263.35-.476.35zm22.73 4.663c.148 0 .294-.065.393-.19.171-.217.134-.531-.083-.702-.162-.127-4.02-3.12-10.648-2.605-.275.021-.481.261-.46.536.022.275.257.501.537.46 6.233-.474 9.915 2.366 9.951 2.395.093.07.202.106.31.106zm-8.868-4.663c.049 0 .1-.007.149-.022 4.79-1.497 8.737-.347 8.777-.336.265.081.543-.07.623-.335.079-.265-.071-.543-.335-.622-.173-.052-4.286-1.247-9.362.338-.264.083-.411.363-.328.627.066.213.263.35.476.35z"/>
          <path fill="#67757F" d="M24.736 30.898c-.097-.258-.384-.392-.643-.294-.552.206-1.076.311-1.559.311-1.152 0-1.561-.306-2.033-.659-.451-.338-.956-.715-1.99-.803v-2.339c0-.276-.224-.5-.5-.5s-.5.224-.5.5v2.373c-.81.115-1.346.439-1.816.743-.568.367-1.059.685-2.083.685-.482 0-1.006-.104-1.558-.311-.258-.095-.547.035-.643.294-.097.259.035.547.293.644.664.247 1.306.373 1.907.373 1.319 0 2.014-.449 2.627-.845.524-.339.98-.631 1.848-.635.992.008 1.358.278 1.815.621.538.403 1.147.859 2.633.859.601 0 1.244-.126 1.908-.373.259-.097.391-.385.294-.644z"/>
          <path fill="#E75A70" d="M19.4 24.807h-2.8c-.64 0-1.163.523-1.163 1.163 0 .639.523 1.163 1.163 1.163h.237v.345c0 .639.523 1.163 1.163 1.163s1.163-.523 1.163-1.163v-.345h.237c.639 0 1.163-.523 1.163-1.163s-.524-1.163-1.163-1.163z"/>
          <path fill="#F18F26" d="M18.022 17.154c-.276 0-.5-.224-.5-.5V8.37c0-.276.224-.5.5-.5s.5.224.5.5v8.284c0 .277-.223.5-.5.5zM21 15.572c-.276 0-.5-.224-.5-.5 0-2.882 1.232-5.21 1.285-5.308.13-.244.435-.334.677-.204.243.13.334.433.204.677-.012.021-1.166 2.213-1.166 4.835 0 .276-.224.5-.5.5zm-6 0c-.276 0-.5-.224-.5-.5 0-2.623-1.155-4.814-1.167-4.835-.13-.244-.038-.546.205-.677.242-.131.545-.039.676.204.053.098 1.285 2.426 1.285 5.308.001.276-.223.5-.499.5z"/>
        </svg>
      </button>
      <section class="panel" hidden>
        <div class="head">
          <div class="title">喵喵的逆袭工具 <span class="version">v${USERSCRIPT_VERSION}</span></div>
          <button class="close" title="收起">×</button>
        </div>
        <div class="tabs">
          <button data-tab="export" class="active">导出数据</button>
          <button data-tab="online">在线策略</button>
          <button data-tab="local">本地策略</button>
        </div>
        <div class="view" data-view="export">
          <div class="scope-card">
            <label class="check"><input class="include-catalog" type="checkbox"> 图鉴基础数据（猫、鼠、道具、规则）</label>
            <label class="check"><input class="include-owned" type="checkbox"> 已拥有猫咪的等级列表</label>
            <div class="stage-choices" role="group" aria-label="页面活动关卡"></div>
            <div class="fixed-stages"><label class="fixed-stage-label"><input class="fixed-stage-enable" type="checkbox"> 固定关卡</label>
              <input class="fixed-stage-input" type="text" autocomplete="off" spellcheck="false" placeholder="关卡 id，例如 1,2,3" aria-label="固定关卡 id，例如 1,2,3">
            </div>
            <div class="js-scope-row" role="radiogroup" aria-label="JS 源码">
              <label class="check"><input class="js-enable" type="checkbox"> JS源码</label>
              <label class="check radio"><input class="js-scope" type="radio" name="export-js-scope" value="battle"> 战斗逻辑</label>
              <label class="check radio"><input class="js-scope" type="radio" name="export-js-scope" value="all"> 全部</label>
            </div>
          </div>
          <div class="actions">
            <button class="primary copy-export">复制所选 JSON</button>
            <button class="download-export">下载所选 JSON</button>
          </div>
          <div class="copy-fallback" hidden>
            <p class="muted">自动复制失败。文本框中的内容已选中，请按 Ctrl+C。</p>
            <textarea readonly></textarea>
          </div>
          <pre class="status export-status">尚未读取。</pre>
        </div>
        <div class="view" data-view="online" hidden>
          <div class="strategy-source">
            <div class="online-strategy-notice" role="status" hidden></div>
            <div class="online-stage-filters" role="group" aria-label="在线策略关卡筛选">
              <span class="online-stage-empty">尚未缓存策略</span>
            </div>
            <div class="online-strategies" role="listbox" aria-label="在线策略列表">
              <div class="online-strategy-empty">点击刷新图标手动拉取策略，之后可直接使用本地缓存。</div>
            </div>
          </div>
        </div>
        <div class="view" data-view="local" hidden>
          <input class="strategy-file" type="file" accept=".json,application/json" hidden>
          <div class="strategy-source">
            <div class="strategy-source-head">
              <span class="strategy-source-title">本地策略</span>
            </div>
            <div class="local-strategy">
              <button class="load-strategy" type="button">选择本地 JSON</button>
              <span class="local-file-status strategy-origin">未选择文件</span>
            </div>
            <div class="muted">选择文件后会自动读取并校验，不需要再点校验。</div>
          </div>
        </div>
        <div class="execution-panel" hidden>
          <div class="execute-options">
            <label class="check warning"><input class="auto-start" type="checkbox" checked> 自动开始战斗</label>
            <label class="check"><input class="silent-run" type="checkbox"> 静默执行</label>
            <label class="speed-option">执行倍速
              <select class="run-speed" aria-label="执行倍速">
                <option value="1">1x</option>
                <option value="2">2x</option>
                <option value="3">3x</option>
                <option value="auto" selected>自动</option>
              </select>
            </label>
          </div>
          <p class="item-warning" hidden></p>
          <div class="actions">
            <button class="primary run" type="button">开始执行</button>
            <button class="auto-run" type="button">自动执行</button>
            <button class="danger stop" type="button">停止</button>
          </div>
          <div class="strategy-summary" aria-label="策略信息">
            <div class="strategy-summary-row"><span class="strategy-summary-label">策略名称：</span><span class="strategy-summary-name strategy-summary-value"></span></div>
            <div class="strategy-summary-row"><span class="strategy-summary-label">适用关卡：</span><span class="strategy-summary-stage strategy-summary-value"></span></div>
            <div class="strategy-summary-row"><span class="strategy-summary-label">策略配队：</span><span class="strategy-summary-team strategy-summary-value"></span></div>
          </div>
          <div class="status run-status" aria-live="polite">请先选择在线策略或本地 JSON 文件。</div>
        </div>
      </section>`;
    return {
      host,
      launcher: root.querySelector(".launcher"),
      panel: root.querySelector(".panel"),
      close: root.querySelector(".close"),
      tabs: [...root.querySelectorAll("[data-tab]")],
      views: [...root.querySelectorAll("[data-view]")],
      includeCatalog: root.querySelector(".include-catalog"),
      includeOwned: root.querySelector(".include-owned"),
      fixedStageEnable: root.querySelector(".fixed-stage-enable"),
      jsScopes: [...root.querySelectorAll(".js-scope")],
      jsEnable: root.querySelector(".js-enable"),
      stageChoices: root.querySelector(".stage-choices"),
      fixedStages: root.querySelector(".fixed-stage-input"),
      copyExport: root.querySelector(".copy-export"),
      downloadExport: root.querySelector(".download-export"),
      copyFallback: root.querySelector(".copy-fallback"),
      copyFallbackText: root.querySelector(".copy-fallback textarea"),
      exportStatus: root.querySelector(".export-status"),
      strategyFile: root.querySelector(".strategy-file"),
      onlineStageFilters: root.querySelector(".online-stage-filters"),
      onlineStrategies: root.querySelector(".online-strategies"),
      onlineStrategyNotice: root.querySelector(".online-strategy-notice"),
      localFileStatus: root.querySelector(".local-file-status"),
      executionPanel: root.querySelector(".execution-panel"),
      autoStart: root.querySelector(".auto-start"),
      silentRun: root.querySelector(".silent-run"),
      runSpeed: root.querySelector(".run-speed"),
      itemWarning: root.querySelector(".item-warning"),
      loadStrategy: root.querySelector(".load-strategy"),
      run: root.querySelector(".run"),
      autoRun: root.querySelector(".auto-run"),
      stop: root.querySelector(".stop"),
      summaryName: root.querySelector(".strategy-summary-name"),
      summaryStage: root.querySelector(".strategy-summary-stage"),
      summaryTeam: root.querySelector(".strategy-summary-team"),
      runStatus: root.querySelector(".run-status"),
    };
  }

  function wireUi() {
    ui.launcher.addEventListener("click", () => {
      ui.panel.hidden = !ui.panel.hidden;
      if (ui.panel.hidden) return;
      showTab(currentTab);
    });
    ui.close.addEventListener("click", () => {
      ui.panel.hidden = true;
    });
    for (const tab of ui.tabs) {
      tab.addEventListener("click", () => showTab(tab.dataset.tab));
    }
    ui.copyExport.addEventListener("click", () => runBusy(async () => {
      await ensureStageOptions();
      const selection = readExportSelection();
      const captured = await captureExport(selection);
      const text = JSON.stringify(captured.full, null, 2);
      if (await copyText(text)) {
        ui.copyFallback.hidden = true;
        setExportStatus(`已复制 ${formatBytes(text.length)} JSON。`);
      } else {
        ui.copyFallbackText.value = text;
        ui.copyFallback.hidden = false;
        ui.copyFallbackText.focus();
        ui.copyFallbackText.select();
        setExportStatus(`浏览器拒绝自动写入剪贴板；已显示 ${formatBytes(text.length)} 文本供手动复制。`);
      }
    }));
    ui.downloadExport.addEventListener("click", () => runBusy(async () => {
      await ensureStageOptions();
      const selection = readExportSelection();
      const captured = await captureExport(selection);
      const text = JSON.stringify(captured.full, null, 2) + "\n";
      download(`ilovecat-export-${stamp()}.json`, text);
      setExportStatus(`已下载所选 JSON（${formatBytes(text.length)}）。`);
    }));
    for (const control of [ui.includeCatalog, ui.includeOwned, ...ui.jsScopes]) {
      control.addEventListener("change", () => {
        syncExportControlState();
        updateExportControls();
      });
    }
    ui.fixedStageEnable.addEventListener("change", () => {
      if (ui.fixedStageEnable.checked) {
        ui.fixedStageEnable.checked = false;
      } else {
        ui.fixedStages.value = "";
      }
      syncExportControlState();
      updateExportControls();
    });
    ui.jsEnable.addEventListener("change", () => {
      if (ui.jsEnable.checked) {
        ui.jsEnable.checked = false;
      } else {
        for (const input of ui.jsScopes) input.checked = false;
      }
      syncExportControlState();
      updateExportControls();
    });
    ui.fixedStages.addEventListener("input", () => {
      syncExportControlState();
      updateExportControls();
    });
    ui.stageChoices.addEventListener("change", (event) => {
      if (event.target.matches(".daily-master")) {
        if (event.target.checked) {
          event.target.checked = false;
        } else {
          for (const input of ui.stageChoices.querySelectorAll(".daily-difficulty-input")) {
            input.checked = false;
          }
        }
      }
      syncExportControlState();
      updateExportControls();
    });
    ui.loadStrategy.addEventListener("click", () => ui.strategyFile.click());
    ui.strategyFile.addEventListener("change", () => runBusy(async () => {
      const file = ui.strategyFile.files?.[0];
      if (!file) return;
      ui.strategyFile.value = "";
      ui.localFileStatus.classList.remove("error");
      ui.localFileStatus.textContent = `正在读取 ${file.name}…`;
      ui.localFileStatus.title = file.name;
      try {
        if (file.size > 2 * 1024 * 1024) throw new Error("策略文件超过 2 MiB，已拒绝读取。");
        const text = await file.text();
        setActiveStrategy(text);
        setRunStatus("本地策略已载入，正在自动校验。");
        const validation = await validateFromUi();
        ui.localFileStatus.textContent = validation.valid ? file.name : `${file.name}（校验失败）`;
        ui.localFileStatus.classList.toggle("error", !validation.valid);
      } catch (error) {
        ui.localFileStatus.textContent = "本地文件读取或校验失败";
        ui.localFileStatus.classList.add("error");
        throw error;
      }
    }));
    ui.onlineStrategies.addEventListener("click", (event) => {
      const button = event.target.closest(".online-strategy");
      if (!button || !button.dataset.strategyId || busy || executor) return;
      runBusy(() => selectOnlineStrategy(button.dataset.strategyId));
    });
    ui.onlineStageFilters.addEventListener("click", (event) => {
      if (event.target.closest(".refresh-strategies")) {
        if (!busy && !executor && !autoExecution) runBusy(() => pullOnlineStrategies());
        return;
      }
      const button = event.target.closest(".online-stage-filter");
      if (!button || !button.dataset.stageId || busy || executor) return;
      selectOnlineStage(button.dataset.stageId);
    });
    ui.runStatus.addEventListener("click", (event) => {
      if (!event.target.closest(".retry-validation") || busy || executor) return;
      runBusy(async () => {
        const validation = await validateFromUi();
        updateLocalFileValidationStatus(validation);
        if (selectedOnlineStrategyId) renderOnlineStrategies();
      });
    });
    ui.run.addEventListener("click", () => runBusy(() => startFromUi()));
    ui.autoRun.addEventListener("click", () => runBusy(() => armAutoExecute()));
    ui.stop.addEventListener("click", () => stopExecutor("用户停止。"));
    ui.runSpeed.addEventListener("change", () => {
      if (!executor) return;
      executor.autoSpeedTarget = 1;
      executor.autoSpeedStuckSince = 0;
      executor.autoSpeedMissingSince = 0;
      const mode = parseSpeedChoice(ui.runSpeed.value);
      if (mode !== "auto" && mode !== 1) executor.autoSpeedRaised = true;
    });
    syncExportControlState();
    updateExportControls();
    syncStrategyControls();
  }

  function hideWorkbench(kind) {
    if (!hiddenWorkbench) {
      hiddenWorkbench = { kind, panelWasOpen: !ui.panel.hidden };
    }
    ui.launcher.hidden = true;
    ui.panel.hidden = true;
  }

  function restoreWorkbench() {
    if (!hiddenWorkbench) return;
    const { panelWasOpen } = hiddenWorkbench;
    hiddenWorkbench = null;
    ui.launcher.hidden = false;
    ui.panel.hidden = !panelWasOpen;
  }

  function registerMenuCommands() {
    unregisterMenuCommands();
    const register = typeof GM_registerMenuCommand === "function"
      ? GM_registerMenuCommand
      : globalThis.GM?.registerMenuCommand?.bind(globalThis.GM);
    if (typeof register !== "function") return;
    try {
      const ids = [
        register("导出上局复核包", exportLastReviewPackage),
        register("重新打开脚本面板", reopenWorkbenchFromMenu),
      ].filter((id) => id != null);
      if (ids.length) pageWindow.__ilovecatMenuCommandIds = ids;
    } catch (error) {
      console.warn("篡改猴菜单命令注册失败", error);
    }
  }

  function unregisterMenuCommands() {
    const ids = pageWindow.__ilovecatMenuCommandIds;
    if (!Array.isArray(ids) || !ids.length) return;
    const unregister = typeof GM_unregisterMenuCommand === "function"
      ? GM_unregisterMenuCommand
      : globalThis.GM?.unregisterMenuCommand?.bind(globalThis.GM);
    if (typeof unregister === "function") {
      for (const id of ids) {
        try {
          unregister(id);
        } catch {
          // The manager may already have removed the command.
        }
      }
    }
    delete pageWindow.__ilovecatMenuCommandIds;
  }

  function reopenWorkbenchFromMenu() {
    if (autoExecution) {
      cancelAutoExecution("", false);
      setRunStatus("已取消自动执行并重新打开脚本面板。");
    }
    hiddenWorkbench = null;
    ui.launcher.hidden = false;
    ui.panel.hidden = false;
    showTab(currentTab);
    syncStrategyControls();
  }

  function exportLastReviewPackage() {
    const review = readStoredReviewPackage();
    if (!review || review.format !== REVIEW_FORMAT) {
      showReviewMenuError("没有可导出的上局复核包。");
      return;
    }
    const text = JSON.stringify(review, null, 2) + "\n";
    download(`ilovecat-review-${stamp()}.json`, text);
  }

  function showReviewMenuError(message) {
    try {
      pageWindow.alert(message);
    } catch {
      console.error(message);
    }
  }

  function installReviewTap() {
    const existing = pageWindow.__ilovecatReviewTapV1;
    if (existing) {
      existing.handler = handleReviewNetworkEvent;
      return;
    }
    const tap = { handler: handleReviewNetworkEvent };
    try {
      const proto = pageWindow.XMLHttpRequest?.prototype;
      if (proto && !proto.__ilovecatReviewTapPatched) {
        const originalOpen = proto.open;
        const originalSend = proto.send;
        proto.open = function(method, url, ...args) {
          this.__ilovecatReviewRequest = {
            method: String(method ?? "GET").toUpperCase(),
            url: String(url ?? ""),
          };
          return originalOpen.call(this, method, url, ...args);
        };
        proto.send = function(body) {
          const request = this.__ilovecatReviewRequest;
          const kind = reviewEndpointKind(request?.url);
          if (!kind) return originalSend.call(this, body);
          const requestEvent = createReviewNetworkEvent({
            transport: "xhr",
            phase: "request",
            kind,
            method: request.method,
            url: request.url,
            body: parseReviewBody(body),
          });
          tap.handler(requestEvent);
          this.addEventListener("loadend", () => {
            tap.handler(createReviewNetworkEvent({
              transport: "xhr",
              phase: "response",
              kind,
              method: request.method,
              url: request.url,
              requestId: requestEvent.id,
              status: this.status,
              response: readReviewXhrResponse(this),
            }));
          }, { once: true });
          return originalSend.call(this, body);
        };
        proto.__ilovecatReviewTapPatched = true;
      }
    } catch (error) {
      console.warn("复核包 XHR 监听安装失败", error);
    }
    try {
      const originalFetch = pageWindow.fetch;
      if (typeof originalFetch === "function" && !originalFetch.__ilovecatReviewTapPatched) {
        const patchedFetch = function(input, init) {
          const url = typeof input === "string" ? input : String(input?.url ?? input);
          const method = String(init?.method || input?.method || "GET").toUpperCase();
          const kind = reviewEndpointKind(url);
          const requestEvent = kind
            ? createReviewNetworkEvent({
              transport: "fetch",
              phase: "request",
              kind,
              method,
              url,
              body: parseReviewBody(init?.body),
            })
            : null;
          if (requestEvent) tap.handler(requestEvent);
          const result = originalFetch.apply(this, arguments);
          if (requestEvent) {
            result.then((response) => {
              response.clone().text().then((text) => {
                tap.handler(createReviewNetworkEvent({
                  transport: "fetch",
                  phase: "response",
                  kind,
                  method,
                  url,
                  requestId: requestEvent.id,
                  status: response.status,
                  response: parseReviewBody(text),
                }));
              }).catch(() => {});
            }, () => {});
          }
          return result;
        };
        patchedFetch.__ilovecatReviewTapPatched = true;
        pageWindow.fetch = patchedFetch;
      }
    } catch (error) {
      console.warn("复核包 fetch 监听安装失败", error);
    }
    pageWindow.__ilovecatReviewTapV1 = tap;
  }

  function detachReviewTap() {
    if (pageWindow.__ilovecatReviewTapV1) {
      pageWindow.__ilovecatReviewTapV1.handler = () => {};
    }
    reviewCapture = null;
  }

  function createReviewNetworkEvent(data) {
    return {
      id: `review-${Date.now()}-${reviewRequestSeq++}`,
      at: new Date().toISOString(),
      ...data,
    };
  }

  // testable:reviewEndpointKind
  function reviewEndpointKind(url) {
    const text = String(url ?? "");
    if (text.includes("/api/cat/battle/finish")) return "finish";
    if (text.includes("/api/cat/battle/start")) return "start";
    return "";
  }
  // end testable:reviewEndpointKind

  function parseReviewBody(body) {
    if (body == null || body === "") return null;
    if (typeof body === "string") {
      try {
        return JSON.parse(body);
      } catch {
        return body;
      }
    }
    try {
      if (typeof pageWindow.URLSearchParams !== "undefined" && body instanceof pageWindow.URLSearchParams) {
        return Object.fromEntries(body.entries());
      }
      if (typeof pageWindow.FormData !== "undefined" && body instanceof pageWindow.FormData) {
        return Object.fromEntries([...body.entries()]);
      }
      return JSON.parse(JSON.stringify(body));
    } catch {
      return { type: Object.prototype.toString.call(body) };
    }
  }

  function readReviewXhrResponse(xhr) {
    try {
      if (xhr.responseType === "" || xhr.responseType === "text") {
        return parseReviewBody(xhr.responseText);
      }
      return parseReviewBody(xhr.response);
    } catch {
      return null;
    }
  }

  function handleReviewNetworkEvent(event) {
    if (!event) return;
    if (event.phase === "request" && event.kind === "start") {
      reviewCapture = {
        capturedAt: event.at,
        start: { request: event, response: null },
        finish: null,
        battle: null,
      };
      return;
    }
    if (event.phase === "response" && event.kind === "start") {
      if (reviewCapture && !reviewCapture.finish) {
        reviewCapture.start.response = event;
      }
      return;
    }
    if (event.phase === "request" && event.kind === "finish") {
      const capture = reviewCapture ?? {
        capturedAt: event.at,
        start: null,
        finish: null,
        battle: null,
      };
      capture.finish = { request: event, response: null };
      capture.battle = collectReviewBattleState(event.body?.run_id);
      persistReviewPackage(buildReviewPackage(capture));
      return;
    }
    if (event.phase === "response" && event.kind === "finish") {
      if (cachedReviewPackage?.finish?.request?.id === event.requestId) {
        cachedReviewPackage.finish.status = Number.isFinite(Number(event.status)) ? Number(event.status) : null;
        cachedReviewPackage.finish.completedAt = event.at ?? null;
        persistReviewPackage(cachedReviewPackage);
      }
    }
  }

  function collectReviewBattleState(expectedRunId = "") {
    try {
      const runtime = findReviewRuntime(expectedRunId);
      const engine = runtime.engine;
      const opts = engine?.opts ?? null;
      const finalSnapshot = typeof engine?.snapshot === "function" ? engine.snapshot() : runtime.snapshot;
      return {
        found: Boolean(engine || runtime.context),
        runId: String(runtime.context?.runId ?? ""),
        seed: Number.isFinite(Number(opts?.seed))
          ? Number(opts.seed)
          : (runtime.context?.seed ?? null),
        stage: cloneReviewValue(opts?.stage ?? null),
        team: cloneReviewValue(opts?.team ?? null),
        contextTeam: cloneReviewValue(runtime.context?.team ?? null),
        items: cloneReviewValue(opts?.items ?? runtime.context?.items ?? null),
        catalog: summarizeReviewCatalog(opts?.catalog),
        final: cloneReviewValue(finalSnapshot),
        engine: engine ? {
          tick: Number(engine.tick),
          time: Number(engine.time),
          result: String(engine.result ?? ""),
          actions: cloneReviewValue(engine.actions ?? []),
          stats: cloneReviewValue(engine.stats ?? null),
          bossDamage: Number(engine.bossDamage ?? 0),
          units: summarizeReviewUnits(engine.units),
        } : null,
      };
    } catch (error) {
      return { found: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  function summarizeReviewCatalog(catalog) {
    if (!catalog || typeof catalog !== "object") return null;
    return cloneReviewValue({
      ...(catalog.schemaVersion != null ? { schemaVersion: catalog.schemaVersion } : {}),
      rules: catalog.rules,
      cats: catalog.cats,
      mice: catalog.mice,
      items: catalog.items,
    });
  }

  function findReviewRuntime(expectedRunId = "") {
    let fallback = null;
    for (const screen of pageDocument.querySelectorAll(".cat-battle-screen")) {
      const runtime = readBattleRuntime(screen);
      if (!runtime.context && !runtime.engine) continue;
      if (!expectedRunId || String(runtime.context?.runId ?? "") === String(expectedRunId)) return runtime;
      fallback ??= runtime;
    }
    return fallback ?? { context: null, snapshot: null, engine: null };
  }

  function summarizeReviewUnits(units) {
    if (!Array.isArray(units)) return null;
    return cloneReviewValue(units.map((unit) => ({
      uid: unit?.uid,
      id: unit?.id,
      side: unit?.side,
      x: unit?.x,
      hp: unit?.hp,
      maxHp: unit?.maxHp,
      dead: unit?.dead,
      ...(unit?.kind ? { kind: unit.kind } : {}),
      ...(unit?.phantom ? { phantom: unit.phantom } : {}),
    })));
  }

  function cloneReviewValue(value) {
    if (value == null) return value;
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      return null;
    }
  }

  // testable:unwrapReviewResponse
  function unwrapReviewResponse(event) {
    const body = event?.response;
    if (body && typeof body === "object" && body.success === true && "data" in body) {
      return cloneReviewValue(body.data);
    }
    return cloneReviewValue(body);
  }
  // end testable:unwrapReviewResponse

  // testable:sanitizeReviewStartData
  function sanitizeReviewStartData(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const output = {};
    for (const key of ["run_id", "seed", "stage", "team", "items", "borrow"]) {
      if (data[key] === undefined) continue;
      if (key === "borrow") {
        const catId = data.borrow?.cat_id;
        if (catId != null) output.borrow = { cat_id: String(catId) };
      } else {
        output[key] = cloneReviewValue(data[key]);
      }
    }
    return output;
  }
  // end testable:sanitizeReviewStartData

  // testable:sanitizeReviewStartRequest
  function sanitizeReviewStartRequest(event) {
    const clone = cloneReviewValue(event);
    if (clone?.body && typeof clone.body === "object" && clone.body.borrow) {
      const catId = clone.body.borrow.cat_id;
      clone.body.borrow = catId != null ? { cat_id: String(catId) } : null;
    }
    return clone;
  }
  // end testable:sanitizeReviewStartRequest

  // testable:buildReviewPackage
  function buildReviewPackage(capture) {
    const startResponse = capture.start?.response ?? null;
    const finishResponse = capture.finish?.response ?? null;
    const startData = sanitizeReviewStartData(unwrapReviewResponse(startResponse));
    const startBody = capture.start?.request?.body ?? null;
    const battle = cloneReviewValue(capture.battle) ?? {};
    if (battle.stage == null) battle.stage = cloneReviewValue(startData?.stage ?? startBody?.stage);
    if (battle.team == null) battle.team = cloneReviewValue(startData?.team ?? startBody?.team);
    if (battle.items == null) battle.items = cloneReviewValue(startData?.items ?? startBody?.items);
    if (battle.seed == null) battle.seed = startData?.seed ?? null;
    if (!battle.runId) battle.runId = String(capture.finish?.request?.body?.run_id ?? startData?.run_id ?? "");
    return {
      format: REVIEW_FORMAT,
      version: REVIEW_VERSION,
      capturedAt: new Date().toISOString(),
      startedAt: capture.capturedAt ?? null,
      pageUrl: `${pageWindow.location.origin}${pageWindow.location.pathname}`,
      userscriptVersion: USERSCRIPT_VERSION,
      start: capture.start ? {
        request: sanitizeReviewStartRequest(capture.start.request),
        status: Number.isFinite(Number(startResponse?.status)) ? Number(startResponse.status) : null,
        data: startData,
      } : null,
      finish: capture.finish ? {
        request: cloneReviewValue(capture.finish.request),
        status: Number.isFinite(Number(finishResponse?.status)) ? Number(finishResponse.status) : null,
        completedAt: finishResponse?.at ?? null,
      } : null,
      battle,
    };
  }
  // end testable:buildReviewPackage

  function persistReviewPackage(review) {
    cachedReviewPackage = review;
    const text = JSON.stringify(review);
    try {
      if (typeof GM_setValue === "function") {
        GM_setValue(REVIEW_STORAGE_KEY, text);
      } else if (typeof globalThis.GM?.setValue === "function") {
        globalThis.GM.setValue(REVIEW_STORAGE_KEY, text);
      } else {
        pageWindow.localStorage.setItem(REVIEW_STORAGE_KEY, text);
      }
    } catch (error) {
      console.warn("上局复核包写入失败", error);
    }
  }

  function readStoredReviewPackage() {
    let raw = null;
    try {
      if (typeof GM_getValue === "function") {
        raw = GM_getValue(REVIEW_STORAGE_KEY, "");
      } else if (typeof globalThis.GM?.getValue === "function") {
        raw = globalThis.GM.getValue(REVIEW_STORAGE_KEY, "");
      } else {
        raw = pageWindow.localStorage.getItem(REVIEW_STORAGE_KEY);
      }
    } catch {
      raw = null;
    }
    if (!raw) return cachedReviewPackage;
    if (typeof raw === "object") return raw;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  function showTab(name) {
    currentTab = name;
    for (const tab of ui.tabs) tab.classList.toggle("active", tab.dataset.tab === name);
    for (const view of ui.views) view.hidden = view.dataset.view !== name;
    ui.executionPanel.hidden = name === "export";
    if (name === "export") ensureStageOptions().catch((error) => setExportStatus(error.message, true));
    if (name === "online") {
      checkOnlineStrategies().catch(() => {});
    }
  }

  async function runBusy(task) {
    if (busy) return;
    busy = true;
    ui.copyExport.disabled = true;
    ui.downloadExport.disabled = true;
    syncStrategyControls();
    try {
      await task();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setExportStatus(message, true);
      setRunStatus(message, true);
    } finally {
      busy = false;
      ui.copyExport.disabled = false;
      ui.downloadExport.disabled = false;
      updateExportControls();
      syncStrategyControls();
    }
  }

  function syncStrategyControls() {
    const locked = busy || Boolean(executor) || Boolean(autoExecution);
    ui.loadStrategy.disabled = locked;
    ui.strategyFile.disabled = locked;
    for (const button of ui.onlineStageFilters.querySelectorAll("button")) button.disabled = locked;
    for (const button of ui.onlineStrategies.querySelectorAll("button")) button.disabled = locked;
    for (const button of ui.runStatus.querySelectorAll(".retry-validation")) button.disabled = locked;
    ui.run.disabled = locked || !activeStrategyText;
    ui.autoRun.disabled = locked || !activeStrategyText;
    ui.stop.disabled = !executor;
  }

  function setActiveStrategy(text, onlineId = "") {
    activeStrategyText = text;
    activeStrategyCats = new Map();
    selectedOnlineStrategyId = onlineId;
    if (onlineId) {
      ui.localFileStatus.textContent = "未选择文件";
      ui.localFileStatus.removeAttribute("title");
      ui.localFileStatus.classList.remove("error");
    }
    for (const button of ui.onlineStrategies.querySelectorAll(".online-strategy")) {
      const selected = Boolean(onlineId) && button.dataset.strategyId === onlineId;
      button.classList.toggle("selected", selected);
      button.setAttribute("aria-selected", String(selected));
      if (!selected) button.querySelector(".online-strategy-details")?.remove();
    }
    clearStrategySummary();
    syncStrategyControls();
  }

  function updateLocalFileValidationStatus(validation) {
    if (selectedOnlineStrategyId) return;
    const status = ui.localFileStatus.textContent;
    if (!status || status === "未选择文件" || status === "本地文件读取或校验失败" || status.startsWith("正在读取 ")) return;
    const fileName = status.replace(/（校验失败）$/, "");
    ui.localFileStatus.textContent = validation.valid ? fileName : `${fileName}（校验失败）`;
    ui.localFileStatus.classList.toggle("error", !validation.valid);
  }

  function clearActiveStrategy(message = "", error = false) {
    activeStrategyText = "";
    activeStrategyCats = new Map();
    selectedOnlineStrategyId = "";
    clearStrategySummary();
    ui.itemWarning.hidden = true;
    ui.itemWarning.textContent = "";
    for (const button of ui.onlineStrategies.querySelectorAll(".online-strategy")) {
      button.classList.remove("selected");
      button.setAttribute("aria-selected", "false");
      button.querySelector(".online-strategy-details")?.remove();
    }
    if (message) setRunStatus(message, error);
    syncStrategyControls();
  }

  function onlineEmpty(message) {
    const empty = document.createElement("div");
    empty.className = "online-strategy-empty";
    empty.textContent = message;
    return empty;
  }

  function renderOnlineStageFilters(stages, emptyMessage = "没有可用关卡") {
    const fragment = document.createDocumentFragment();
    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.className = "refresh-strategies";
    refresh.title = "手动拉取策略并缓存";
    refresh.setAttribute("aria-label", "手动拉取策略并缓存");
    refresh.innerHTML = REFRESH_ICON_SVG;
    if (!stages.length) {
      const empty = document.createElement("span");
      empty.className = "online-stage-empty";
      empty.textContent = emptyMessage;
      fragment.append(empty);
    }
    for (const stage of stages) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "online-stage-filter";
      button.dataset.stageId = String(stage.id);
      const selected = String(stage.id) === selectedOnlineStageId;
      button.classList.toggle("selected", selected);
      button.setAttribute("aria-pressed", String(selected));
      button.textContent = `${stage.name} · ${stage.id} (${stage.count})`;
      fragment.append(button);
    }
    ui.onlineStageFilters.classList.remove("loading");
    ui.onlineStageFilters.replaceChildren(refresh, fragment);
  }

  function renderOnlineStrategies() {
    if (onlineStrategyPullPromise) return;
    ui.onlineStrategies.classList.remove("loading");
    if (!onlineStrategyIndex) {
      renderOnlineStageFilters([], "尚未缓存策略");
      ui.onlineStrategies.replaceChildren(onlineEmpty("点击刷新图标手动拉取策略，之后可直接使用本地缓存。"));
      syncStrategyControls();
      return;
    }
    const active = activeOnlineStrategies(onlineStrategyIndex);
    if (selectedOnlineStrategyId && !active.some((entry) => entry.id === selectedOnlineStrategyId)) {
      clearActiveStrategy("原在线策略已过期或移除，请重新选择策略。", true);
    }
    const stages = buildOnlineStageFilters(onlineStrategyIndex);
    if (!stages.some((stage) => String(stage.id) === selectedOnlineStageId)) {
      selectedOnlineStageId = stages.length ? String(stages[0].id) : "";
    }
    renderOnlineStageFilters(stages);
    const visible = filterStrategiesByStage(onlineStrategyIndex, selectedOnlineStageId);
    const fragment = document.createDocumentFragment();
    for (const entry of visible) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "online-strategy";
      button.dataset.strategyId = entry.id;
      button.setAttribute("role", "option");
      const selected = entry.id === selectedOnlineStrategyId;
      button.classList.toggle("selected", selected);
      button.setAttribute("aria-selected", String(selected));

      const titleRow = document.createElement("span");
      titleRow.className = "online-strategy-title-row";
      const title = document.createElement("span");
      title.className = "online-strategy-title";
      title.textContent = entry.title;
      titleRow.append(title);
      for (const tagText of entry.tags) {
        const tag = document.createElement("span");
        tag.className = "online-strategy-tag";
        tag.textContent = tagText;
        titleRow.append(tag);
      }

      button.append(titleRow);
      if (selected) {
        const details = document.createElement("span");
        details.className = "online-strategy-details";
        const team = document.createElement("span");
        team.className = "online-strategy-meta online-strategy-team";
        renderCatTeam(team, entry.team.map((cat) => ({
          name: cat.name,
          level: cat.level,
          tier: activeStrategyCats.get(String(cat.id))?.tier ?? cat.tier ?? "",
        })));
        const description = document.createElement("span");
        description.className = "online-strategy-description";
        description.textContent = entry.description;
        details.append(team, description);
        button.append(details);
      }
      fragment.append(button);
    }
    if (!visible.length) {
      fragment.append(onlineEmpty(!onlineStrategyIndex.strategies.length
        ? "索引中没有在线策略。"
        : active.length
          ? "当前关卡没有有效策略。"
          : "索引中的策略均已过期。"));
    }
    ui.onlineStrategies.replaceChildren(fragment);
    syncStrategyControls();
  }

  function scheduleOnlineStrategyExpiry(index) {
    if (strategyExpiryTimer) clearTimeout(strategyExpiryTimer);
    strategyExpiryTimer = null;
    const now = Date.now();
    const next = (Array.isArray(index?.strategies) ? index.strategies : [])
      .map((entry) => Date.parse(entry?.expiresAt ?? ""))
      .filter((at) => Number.isFinite(at) && at > now)
      .sort((left, right) => left - right)[0];
    if (!Number.isFinite(next)) return;
    const delay = Math.min(next - now + 25, 2147483647);
    strategyExpiryTimer = setTimeout(() => {
      strategyExpiryTimer = null;
      if (!onlineStrategyIndex) return;
      renderOnlineStrategies();
      scheduleOnlineStrategyExpiry(onlineStrategyIndex);
    }, delay);
  }

  function selectOnlineStage(stageId) {
    if (!onlineStrategyIndex) return;
    const stages = buildOnlineStageFilters(onlineStrategyIndex);
    if (!stages.some((stage) => String(stage.id) === String(stageId))) return;
    if (String(stageId) === selectedOnlineStageId) return;
    const activeEntry = activeOnlineStrategies(onlineStrategyIndex)
      .find((entry) => entry.id === selectedOnlineStrategyId);
    selectedOnlineStageId = String(stageId);
    if (selectedOnlineStrategyId && (!activeEntry || Number(activeEntry.stage.id) !== Number(stageId))) {
      clearActiveStrategy("已切换关卡筛选，请重新选择该关卡的策略。");
    }
    renderOnlineStrategies();
  }

  function setOnlineStrategyNotice(message, state = "") {
    ui.onlineStrategyNotice.textContent = message;
    ui.onlineStrategyNotice.hidden = !message;
    ui.onlineStrategyNotice.classList.toggle("update", state === "update");
    ui.onlineStrategyNotice.classList.toggle("error", state === "error");
  }

  function applyOnlineStrategyCache(cache) {
    onlineStrategyCache = cache;
    onlineStrategyIndex = cache.index;
    scheduleOnlineStrategyExpiry(cache.index);
  }

  async function loadCachedOnlineStrategies() {
    onlineStrategyCacheLoadPromise ??= (async () => {
      try {
        const raw = typeof GM_getValue === "function"
          ? await GM_getValue(ONLINE_STRATEGY_STORAGE_KEY, "")
          : typeof globalThis.GM?.getValue === "function"
            ? await globalThis.GM.getValue(ONLINE_STRATEGY_STORAGE_KEY, "")
            : pageWindow.localStorage.getItem(ONLINE_STRATEGY_STORAGE_KEY);
        if (raw) applyOnlineStrategyCache(parseOnlineStrategyCache(raw));
      } catch {
        setOnlineStrategyNotice("本地缓存读取失败，请手动拉取策略。", "error");
      }
      renderOnlineStrategies();
    })();
    return onlineStrategyCacheLoadPromise;
  }

  async function saveOnlineStrategyCache(cache) {
    const text = JSON.stringify(cache);
    if (typeof GM_setValue === "function") {
      await GM_setValue(ONLINE_STRATEGY_STORAGE_KEY, text);
    } else if (typeof globalThis.GM?.setValue === "function") {
      await globalThis.GM.setValue(ONLINE_STRATEGY_STORAGE_KEY, text);
    } else {
      pageWindow.localStorage.setItem(ONLINE_STRATEGY_STORAGE_KEY, text);
    }
  }

  async function checkOnlineStrategies() {
    await loadCachedOnlineStrategies();
    if (onlineStrategyPullPromise) return;
    if (onlineStrategyCheckPromise) return onlineStrategyCheckPromise;
    renderOnlineStrategies();
    const cache = onlineStrategyCache;
    const token = onlineStrategyCheckToken;
    setOnlineStrategyNotice("正在检查策略更新…");
    onlineStrategyCheckPromise = (async () => {
      try {
        const changed = await checkOnlineStrategyUpdates(cache);
        if (token !== onlineStrategyCheckToken) return;
        if (!cache) {
          setOnlineStrategyNotice("在线策略可手动拉取，点击刷新图标保存到本地。", "update");
        } else if (changed) {
          setOnlineStrategyNotice("在线策略有更新，点击刷新图标手动拉取。", "update");
        } else if (changed === null) {
          setOnlineStrategyNotice("暂时无法确认策略更新，可点击刷新图标手动拉取。");
        } else {
          setOnlineStrategyNotice("");
        }
      } catch (error) {
        if (token === onlineStrategyCheckToken) {
          setOnlineStrategyNotice(`检查更新失败：${error.message} ${cache ? "仍可使用未过期的缓存策略。" : "可点击刷新图标手动拉取。"}`, "error");
        }
      }
    })();
    try {
      await onlineStrategyCheckPromise;
    } finally {
      onlineStrategyCheckPromise = null;
    }
  }

  async function pullOnlineStrategies() {
    await loadCachedOnlineStrategies();
    if (onlineStrategyPullPromise) return onlineStrategyPullPromise;
    onlineStrategyCheckToken++;
    setOnlineStrategyNotice("");
    ui.onlineStageFilters.classList.add("loading");
    ui.onlineStageFilters.replaceChildren();
    ui.onlineStrategies.classList.add("loading");
    ui.onlineStrategies.replaceChildren(onlineEmpty("正在拉取策略列表和详情并缓存…"));
    onlineStrategyPullPromise = (async () => {
      const cache = await downloadOnlineStrategyCache();
      await saveOnlineStrategyCache(cache);
      if (selectedOnlineStrategyId) clearActiveStrategy("策略缓存已更新，请重新选择在线策略。");
      applyOnlineStrategyCache(cache);
      setOnlineStrategyNotice("策略已拉取并保存到本地。");
      return cache;
    })();
    try {
      return await onlineStrategyPullPromise;
    } catch (error) {
      setOnlineStrategyNotice(`拉取或缓存失败：${error.message} ${onlineStrategyCache ? "原缓存已保留。" : "请点击刷新图标重试。"}`, "error");
      throw error;
    } finally {
      onlineStrategyPullPromise = null;
      renderOnlineStrategies();
    }
  }

  async function selectOnlineStrategy(id) {
    await loadCachedOnlineStrategies();
    const index = onlineStrategyIndex;
    if (!index) throw new Error("尚未缓存在线策略，请先手动拉取。");
    const entry = activeOnlineStrategies(index).find((strategy) => strategy.id === id);
    if (!entry) {
      const known = index.strategies.find((strategy) => strategy.id === id);
      throw new Error(known ? "选中的在线策略已过期，请刷新后重新选择。" : "选中的在线策略已不在最新索引中，请刷新后重试。");
    }
    setRunStatus("正在载入策略并自动校验…");
    const text = onlineStrategyCache.documents[entry.id]?.text;
    if (!text) throw new Error("策略详情缓存缺失，请重新手动拉取。");
    validateIndexedStrategy(index, entry, parseStrategy(text));
    setActiveStrategy(text, entry.id);
    renderOnlineStrategies();
    await validateFromUi();
    renderOnlineStrategies();
  }

  function setExportStatus(message, error = false) {
    ui.exportStatus.textContent = message;
    ui.exportStatus.classList.toggle("error", error);
    ui.exportStatus.classList.toggle("ok", !error);
  }

  function setRunStatus(message, error = false) {
    ui.runStatus.textContent = message;
    ui.runStatus.classList.toggle("error", error);
    ui.runStatus.classList.toggle("ok", !error && !message.startsWith("运行中"));
  }

  function setValidationResults(results) {
    ui.runStatus.classList.remove("error", "ok");
    const fragment = document.createDocumentFragment();
    for (const result of results) {
      const line = document.createElement("div");
      line.className = `validation-line ${result.type}`;
      line.textContent = result.text;
      fragment.append(line);
    }
    if (activeStrategyText && results.some((result) => result.type === "error")) {
      const row = document.createElement("div");
      row.className = "validation-retry-row";
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "retry-validation";
      retry.title = "重新校验策略";
      retry.setAttribute("aria-label", "重新校验策略");
      retry.disabled = busy || Boolean(executor);
      retry.innerHTML = REFRESH_ICON_SVG;
      row.append(retry);
      fragment.append(row);
    }
    ui.runStatus.replaceChildren(fragment);
  }

  function clearStrategySummary() {
    ui.summaryName.textContent = "";
    ui.summaryStage.textContent = "";
    ui.summaryTeam.replaceChildren();
  }

  function renderStrategySummary(summary) {
    ui.summaryName.textContent = summary.name;
    ui.summaryStage.textContent = summary.stage;
    renderCatTeam(ui.summaryTeam, summary.team, "、");
  }

  function renderCatTeam(target, cats, separator = "") {
    const ordered = sortCatsByTier(cats);
    target.replaceChildren();
    ordered.forEach((cat, index) => {
      if (index && separator) target.append(separator);
      const entry = document.createElement("span");
      entry.className = "strategy-cat";
      const name = document.createElement("span");
      name.className = "strategy-cat-name";
      const level = document.createElement("span");
      level.className = "strategy-cat-level";
      const tier = String(cat.tier || "").toLowerCase();
      if (["c", "b", "a", "s"].includes(tier)) name.classList.add("tier-" + tier);
      name.textContent = cat.name;
      level.textContent = "(" + cat.level + ")";
      entry.append(name, level);
      target.append(entry);
    });
  }

  // testable:sortCatsByTier
  function sortCatsByTier(cats) {
    const tierOrder = ["C", "B", "A", "S"];
    return (Array.isArray(cats) ? cats : [])
      .map((cat, index) => ({ cat, index }))
      .sort((left, right) => {
        const leftRank = tierOrder.indexOf(String(left.cat?.tier ?? "").toUpperCase());
        const rightRank = tierOrder.indexOf(String(right.cat?.tier ?? "").toUpperCase());
        return (leftRank < 0 ? tierOrder.length : leftRank) - (rightRank < 0 ? tierOrder.length : rightRank)
          || left.index - right.index;
      })
      .map(({ cat }) => cat);
  }
  // end testable:sortCatsByTier

  async function apiGet(name) {
    const uid = localStorage.getItem("uid");
    if (!uid) throw new Error("未找到登录态 uid，请确认当前页面已经登录。");
    const response = await fetch(`/api/cat/battle/${name}`, {
      credentials: "same-origin",
      cache: "no-store",
      headers: { "New-Api-User": uid },
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.success) {
      throw new Error(`/api/cat/battle/${name}: ${body?.message || `HTTP ${response.status}`}`);
    }
    return body.data;
  }

  // testable:buildStageEntries
  function buildStageEntries(catalog, endless, raid, daily, boss, now = Date.now()) {
    const entries = [];
    const seen = new Set();
    const add = (stage, kind, metadata = {}) => {
      if (stage?.id == null) return;
      const key = `${kind}:${stage.id}`;
      if (seen.has(key)) return;
      seen.add(key);
      entries.push({ key, kind, stage, ...metadata });
    };
    add(endless?.stage, "endless", {
      endlessMeta: { season: endless?.season, ends: endless?.ends },
    });
    for (const stage of daily?.choices ?? []) {
      add(stage, "daily");
      const entry = entries.at(-1);
      if (entry?.key === "daily:" + stage.id) entry.dailyChosen = daily.chosen === stage.daily;
    }
    const activeRaid = raid?.stage && raid.ended !== true ? raid : null;
    if (activeRaid) {
      add(activeRaid.stage, "raid", { raidMeta: {
        eventId: activeRaid.raid?.id ?? null,
        starts: activeRaid.raid?.start ?? null,
        ends: activeRaid.raid?.end ?? null,
        running: Boolean(activeRaid.running),
      } });
    }
    const endsAt = Number(boss?.ends) * 1000;
    if (boss?.stage?.boss_mode && Number.isFinite(endsAt) && endsAt > now && endsAt <= 8.64e15) {
      add(boss.stage, "boss", { bossMeta: {
        season: boss.monday,
        endsAt: new Date(endsAt).toISOString(),
        modeName: boss.mode?.name ?? boss.stage.boss_mode,
      } });
    }
    for (const stage of catalog?.stages ?? []) add(stage, "campaign");
    return entries;
  }
  // end testable:buildStageEntries

  // testable:buildSelectedSnapshot
  function buildSelectedSnapshot({ catalog, selectedStages, includeCatalog, capturedAt, source }) {
    const campaign = selectedStages.filter((entry) => entry.kind === "campaign");
    const endless = selectedStages.find((entry) => entry.kind === "endless") ?? null;
    const daily = selectedStages.find((entry) => entry.kind === "daily" && entry.dailyChosen)
      ?? selectedStages.find((entry) => entry.kind === "daily")
      ?? null;
    const raid = selectedStages.find((entry) => entry.kind === "raid") ?? null;
    const boss = selectedStages.find((entry) => entry.kind === "boss") ?? null;
    const catalogStages = selectedStages.filter((entry) => entry.kind !== "endless" && entry.kind !== "boss");
    const snapshot = { schemaVersion: 1, capturedAt, source };
    if (includeCatalog) {
      snapshot.catalog = {};
      for (const key of ["cats", "mice", "items", "rules"]) {
        if (catalog?.[key] !== undefined) snapshot.catalog[key] = catalog[key];
      }
      if (catalogStages.length) snapshot.catalog.stages = catalogStages.map((entry) => entry.stage);
    }
    const primary = endless?.stage ?? daily?.stage ?? boss?.stage ?? raid?.stage ?? campaign[0]?.stage ?? null;
    if (primary) snapshot.stage = primary;
    if (endless?.endlessMeta) snapshot.endlessMeta = endless.endlessMeta;
    if (raid?.raidMeta) snapshot.raidMeta = raid.raidMeta;
    if (boss) {
      snapshot.bossStage = boss.stage;
      snapshot.bossMeta = boss.bossMeta;
    }
    return snapshot;
  }
  // end testable:buildSelectedSnapshot

  async function loadStageSources({ requireState = false } = {}) {
    const optional = (name) => apiGet(name).then(
      (data) => ({ data, error: null }),
      (error) => ({ data: null, error }),
    );
    const [catalog, endless, raidResult, bossResult, stateResult] = await Promise.all([
      apiGet("catalog"),
      apiGet("endless"),
      optional("raid"),
      optional("boss"),
      optional("state"),
    ]);
    if (!catalog) throw new Error("接口返回缺少 catalog。");
    if (requireState && !stateResult.data) throw new Error("接口返回缺少 state。");
    return {
      catalog,
      endless,
      state: stateResult.data,
      stateError: stateResult.error,
      raid: raidResult.data,
      raidError: raidResult.error,
      boss: bossResult.data,
      bossError: bossResult.error,
    };
  }

  async function ensureStageOptions() {
    if (stageOptions) return stageOptions;
    if (stageOptionsPromise) return stageOptionsPromise;
    stageOptionsPromise = (async () => {
      setExportStatus("正在读取页面可选关卡…");
      const sources = await loadStageSources();
      const { catalog, endless, raid, raidError, boss, bossError, state, stateError } = sources;
      const entries = buildStageEntries(catalog, endless, raid, state?.daily, boss);
      if (!entries.length) throw new Error("页面没有返回可导出的关卡。");
      stageOptions = { ...sources, entries };
      renderStageOptions(entries);
      updateExportControls();
      const campaignCount = entries.filter((entry) => entry.kind === "campaign").length;
      const endlessCount = entries.filter((entry) => entry.kind === "endless").length;
      const dailyCount = entries.filter((entry) => entry.kind === "daily").length;
      const raidCount = entries.filter((entry) => entry.kind === "raid").length;
      const bossCount = entries.filter((entry) => entry.kind === "boss").length;
      const failed = [
        stateError ? `每日任务读取失败：${stateError.message}` : "",
        raidError ? `限时全服头目读取失败：${raidError.message}` : "",
        bossError ? `本周全服头目读取失败：${bossError.message}` : "",
      ].filter(Boolean).join("\n");
      setExportStatus(`已读取 ${campaignCount} 个普通关卡、${endlessCount} 个当前无尽关卡、${dailyCount} 个每日任务关卡、${bossCount} 个本周全服头目和 ${raidCount} 个限时全服头目。${failed ? "\n" + failed : ""}`);
      return stageOptions;
    })().finally(() => {
      stageOptionsPromise = null;
    });
    return stageOptionsPromise;
  }

  function renderStageOptions(entries) {
    const visibleEntries = entries.filter((entry) => entry.kind !== "campaign");
    const selectedBefore = new Set(
      [...ui.stageChoices.querySelectorAll("input[data-stage-key]:checked")].map((input) => input.value),
    );
    const fragment = document.createDocumentFragment();
    const createStageInput = (entry) => {
      const input = document.createElement("input");
      input.type = "checkbox";
      input.value = entry.key;
      input.dataset.stageKey = entry.key;
      input.checked = selectedBefore.has(entry.key);
      return input;
    };
    for (const entry of visibleEntries.filter((item) => item.kind !== "daily")) {
      const input = createStageInput(entry);
      const label = document.createElement("label");
      label.className = "stage-option";
      const kind = document.createElement("span");
      kind.className = "stage-kind";
      kind.textContent = entry.kind === "endless"
        ? "当前无尽"
        : entry.kind === "boss" ? "全服头目" : "限时活动";
      const detail = document.createElement("span");
      detail.textContent = entry.stage.name || "未命名关卡";
      label.title = `${kind.textContent}：${detail.textContent}`;
      label.append(input, kind, detail);
      fragment.append(label);
    }
    const dailyEntries = visibleEntries.filter((entry) => entry.kind === "daily");
    if (dailyEntries.length) {
      const row = document.createElement("div");
      row.className = "daily-stage-row";
      const master = document.createElement("label");
      master.className = "stage-option";
      const masterInput = document.createElement("input");
      masterInput.type = "checkbox";
      masterInput.className = "daily-master";
      masterInput.checked = false;
      masterInput.setAttribute("aria-label", "每日任务");
      const kind = document.createElement("span");
      kind.className = "stage-kind";
      kind.textContent = "每日任务";
      master.append(masterInput, kind);

      const difficulties = document.createElement("div");
      difficulties.className = "daily-difficulties";
      for (const entry of dailyEntries) {
        const label = document.createElement("label");
        label.className = "daily-difficulty";
        const input = createStageInput(entry);
        input.classList.add("daily-difficulty-input");
        const name = document.createElement("span");
        name.textContent = dailyDifficultyLabel(entry);
        label.append(input, name);
        difficulties.append(label);
      }
      row.append(master, difficulties);
      fragment.append(row);
    }
    ui.stageChoices.replaceChildren(fragment);
    syncExportControlState();
    updateExportControls();
  }

  function dailyDifficultyLabel(entry) {
    return {
      easy: "简单",
      normal: "普通",
      hard: "困难",
      hell: "地狱",
    }[entry.stage.daily] || entry.stage.name || "未知难度";
  }

  // testable:parseFixedStageIds
  function parseFixedStageIds(value) {
    const text = String(value ?? "").trim();
    if (!text) return [];
    const ids = [];
    for (const token of text.split(/[,，\s]+/u).filter(Boolean)) {
      if (!/^\d+$/.test(token)) {
        throw new Error("固定关卡格式有误：“" + token + "”；请输入关卡 id，例如 1,2,3。");
      }
      const id = Number(token);
      if (!Number.isSafeInteger(id) || id < 1) {
        throw new Error("固定关卡 id 无效：“" + token + "”。");
      }
      if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  }
  // end testable:parseFixedStageIds

  function readExportSelection() {
    const checkedStageKeys = [...ui.stageChoices.querySelectorAll("input[data-stage-key]:checked")]
      .map((input) => input.value);
    const fixedStageKeys = parseFixedStageIds(ui.fixedStages.value);
    const fixedKeys = fixedStageKeys
      .map((id) => "campaign:" + id);
    return {
      includeCatalog: ui.includeCatalog.checked,
      includeOwned: ui.includeOwned.checked,
      stageKeys: [...new Set([
        ...checkedStageKeys,
        ...fixedKeys,
      ])],
      jsScope: ui.jsScopes.find((input) => input.checked)?.value ?? "none",
    };
  }

  function syncExportControlState() {
    ui.fixedStageEnable.checked = ui.fixedStages.value.trim() !== "";
    ui.jsEnable.checked = ui.jsScopes.some((input) => input.checked);
    const dailyMaster = ui.stageChoices.querySelector(".daily-master");
    if (dailyMaster) {
      dailyMaster.checked = [...ui.stageChoices.querySelectorAll(".daily-difficulty-input")]
        .some((input) => input.checked);
    }
  }

  function updateExportControls() {
    const stageInputs = [...ui.stageChoices.querySelectorAll("input[data-stage-key]")];
    const hasData = ui.includeCatalog.checked || ui.includeOwned.checked
      || stageInputs.some((input) => input.checked)
      || ui.fixedStages.value.trim() !== ""
      || ui.jsScopes.some((input) => input.checked);
    if (busy) return;
    ui.copyExport.disabled = !hasData;
    ui.downloadExport.disabled = !hasData;
  }

  async function captureExport(selection) {
    const needsState = selection.includeOwned;
    const hasData = selection.includeCatalog || needsState || selection.stageKeys.length
      || selection.jsScope !== "none";
    if (!hasData) throw new Error("至少选择一项导出内容。");
    setExportStatus("正在读取所选数据和页面关卡…");
    const sources = await loadStageSources({ requireState: needsState });
    const { catalog, state, raid, raidError, boss, bossError, stateError } = sources;
    const entries = buildStageEntries(catalog, sources.endless, raid, state?.daily, boss);
    stageOptions = { ...sources, entries };
    renderStageOptions(entries);
    const allowedKeys = new Set(entries.map((entry) => entry.key));
    const selectedStages = entries.filter((entry) => selection.stageKeys.includes(entry.key));
    const wantsRaid = selection.stageKeys.some((key) => key.startsWith("raid:"));
    const wantsBoss = selection.stageKeys.some((key) => key.startsWith("boss:"));
    const wantsDaily = selection.stageKeys.some((key) => key.startsWith("daily:"));
    if (wantsDaily && stateError) {
      throw new Error(`所选每日任务关卡读取失败：${stateError.message}`);
    }
    if (wantsDaily && !selectedStages.some((entry) => entry.kind === "daily")) {
      throw new Error("所选每日任务关卡已更新，请重新勾选。");
    }
    if (wantsRaid && raidError) {
      throw new Error(`所选限时全服头目读取失败：${raidError.message}`);
    }
    if (wantsRaid && !selectedStages.some((entry) => entry.kind === "raid")) {
      throw new Error("所选限时全服头目已结束或当前不可用，请重新勾选。");
    }
    if (wantsBoss && bossError) {
      throw new Error(`所选全服头目读取失败：${bossError.message}`);
    }
    if (wantsBoss && !selectedStages.some((entry) => entry.kind === "boss")) {
      throw new Error("所选全服头目已轮换或当前不可用，请重新勾选。");
    }
    if (selection.stageKeys.some((key) => !allowedKeys.has(key))) {
      throw new Error("所选关卡已不在当前页面数据中，请检查固定关卡 id 或重新勾选活动关卡。");
    }

    const capturedAt = new Date().toISOString();
    const pagePath = location.origin + location.pathname;
    const snapshot = selection.includeCatalog || selectedStages.length
      ? buildSelectedSnapshot({
        catalog,
        selectedStages,
        includeCatalog: selection.includeCatalog,
        capturedAt,
        source: pagePath,
      })
      : null;
    const roster = needsState ? buildRoster(catalog, state) : null;
    let client = null;
    if (selection.jsScope !== "none") {
      setExportStatus("正在识别并读取所选战斗 JS…");
      client = await captureClientLogic(selection.jsScope);
    }
    const stageSelection = selectedStages.map((entry) => ({
      kind: entry.kind,
      id: entry.stage.id,
      name: entry.stage.name ?? null,
      waves: entry.stage.waves?.length ?? 0,
    }));
    const full = {
      format: EXPORT_FORMAT,
      version: 2,
      capturedAt,
      selection: {
        catalog: selection.includeCatalog,
        ownedUnits: selection.includeOwned,
        stages: stageSelection,
        scripts: selection.jsScope,
      },
      ...(snapshot ? { snapshot } : {}),
      ...(roster ? { roster } : {}),
      ...(client ? { client } : {}),
    };
    const summary = [];
    if (selection.includeCatalog) {
      summary.push(`图鉴：${catalog.cats?.length ?? 0} 猫 / ${catalog.mice?.length ?? 0} 鼠`);
    }
    summary.push(`关卡：已选 ${selectedStages.length} 个，每关含完整波次`);
    if (roster) {
      summary.push(`额外信息：已拥有 ${roster.ownedUnits.length} 只猫咪`);
    }
    if (client) {
      const bundleSize = client.battleBundles.reduce((total, item) => total + item.bytes, 0);
      summary.push(`战斗逻辑 JS：${client.battleBundles.length} 个 bundle，${formatBytes(bundleSize)}${client.allScripts ? "；另含全部同源脚本正文" : ""}`);
    }
    setExportStatus(summary.join("\n"));
    return { full, snapshot };
  }

  // testable:buildRoster
  function buildRoster(catalog, state) {
    const cats = new Map((catalog.cats ?? []).map((cat) => [cat.id, cat]));
    return {
      ownedUnits: (state.units ?? [])
        .filter((unit) => unit.owned)
        .map((unit) => ({
          id: unit.cat_id,
          name: cats.get(unit.cat_id)?.name ?? unit.cat_id,
          level: Number(unit.level),
        })),
    };
  }
  // end testable:buildRoster

  async function captureClientLogic(jsScope) {
    if (jsScope !== "battle" && jsScope !== "all") {
      throw new Error(`未知的 JS 导出范围：${jsScope}`);
    }
    const includeAllScripts = jsScope === "all";
    const all = loadedScripts();
    const cache = new Map();
    const load = async (url) => {
      if (!cache.has(url)) {
        const response = await fetch(url, { credentials: "same-origin", cache: "force-cache" });
        if (!response.ok) throw new Error(`读取 JS 失败：${new URL(url).pathname} (HTTP ${response.status})`);
        cache.set(url, await response.text());
      }
      return cache.get(url);
    };
    const markerSets = [
      ["this.random=function", "catsOnField", "slotCooldowns"],
      ["this.random = function", "catsOnField", "slotCooldowns"],
      ["cat-battle-screen", "catBaseHp", "enemyBaseHp", "cannonCharge"],
    ];
    const isBattleBundle = (text) => markerSets.some((markers) => markers.every((marker) => text.includes(marker)));
    let hits = [];
    const preferred = all.filter((item) => item.path.includes("/async/"));
    for (const candidate of preferred.length ? preferred : all) {
      const text = await load(candidate.url);
      if (isBattleBundle(text)) hits.push({ ...candidate, text });
    }
    if (hits.length === 0 && preferred.length) {
      for (const candidate of all.filter((item) => !preferred.includes(item))) {
        const text = await load(candidate.url);
        if (isBattleBundle(text)) hits.push({ ...candidate, text });
      }
    }
    if (hits.length === 0) {
      throw new Error("没有在已加载脚本中找到战斗逻辑 JS。请先在本标签页进入一次战斗界面（无需正在战斗），再导出。");
    }
    const battleBundles = [];
    for (const hit of hits) {
      battleBundles.push({
        path: hit.path,
        url: hit.url,
        bytes: new TextEncoder().encode(hit.text).length,
        sha256: await sha256(hit.text),
        text: hit.text,
      });
    }
    let allScripts;
    if (includeAllScripts) {
      allScripts = [];
      for (const item of all) {
        const text = await load(item.url);
        allScripts.push({
          path: item.path,
          url: item.url,
          bytes: new TextEncoder().encode(text).length,
          sha256: await sha256(text),
          text,
        });
      }
    }
    return {
      detectedBy: markerSets,
      battleBundles,
      loadedScripts: all.map(({ path, url, bytes }) => ({ path, url, bytes })),
      ...(allScripts ? { allScripts } : {}),
    };
  }

  function loadedScripts() {
    const seen = new Map();
    for (const entry of performance.getEntriesByType("resource")) {
      let url;
      try {
        url = new URL(entry.name, location.href);
      } catch {
        continue;
      }
      if (url.origin !== location.origin || !/\.js$/i.test(url.pathname) || seen.has(url.href)) continue;
      seen.set(url.href, {
        path: url.pathname,
        url: url.href,
        bytes: Number(entry.decodedBodySize || entry.transferSize || 0),
      });
    }
    return [...seen.values()].sort((left, right) => left.path.localeCompare(right.path));
  }

  async function sha256(text) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  function download(filename, text) {
    const url = URL.createObjectURL(new Blob([text], { type: "application/json;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = "none";
    document.documentElement.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.documentElement.append(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    }
  }

  function stamp() {
    const date = new Date();
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
    return `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
  }

  // testable:onlineStrategyExpiryError
  function onlineStrategyExpiryError(selectedId = selectedOnlineStrategyId, index = onlineStrategyIndex, now = Date.now()) {
    if (!selectedId) return "";
    const entry = (Array.isArray(index?.strategies) ? index.strategies : [])
      .find((item) => item.id === selectedId);
    if (!entry) return "在线策略已从有效索引移除，请重新选择。";
    if (isStrategyExpired(entry, now)) return "在线策略已过期，请重新选择。";
    return "";
  }
  // end testable:onlineStrategyExpiryError

  // testable:isStrategyExpired
  function isStrategyExpired(entry, now = Date.now()) {
    if (!entry?.expiresAt) return false;
    const expiresAt = Date.parse(entry.expiresAt);
    return Number.isFinite(expiresAt) && now >= expiresAt;
  }
  // end testable:isStrategyExpired

  // testable:activeOnlineStrategies
  function activeOnlineStrategies(index, now = Date.now()) {
    return (Array.isArray(index?.strategies) ? index.strategies : [])
      .filter((entry) => !isStrategyExpired(entry, now));
  }
  // end testable:activeOnlineStrategies

  // testable:buildOnlineStageFilters
  function buildOnlineStageFilters(index, now = Date.now()) {
    const stages = [];
    const byId = new Map();
    for (const strategy of activeOnlineStrategies(index, now)) {
      const id = Number(strategy?.stage?.id);
      const name = String(strategy?.stage?.name ?? "").trim();
      if (!Number.isInteger(id) || id < 1 || !name) continue;
      let stage = byId.get(id);
      if (!stage) {
        stage = { id, name, count: 0 };
        byId.set(id, stage);
        stages.push(stage);
      }
      stage.count++;
    }
    return stages;
  }
  // end testable:buildOnlineStageFilters

  // testable:filterStrategiesByStage
  function filterStrategiesByStage(index, stageId, now = Date.now()) {
    const expected = String(stageId);
    return activeOnlineStrategies(index, now)
      .filter((strategy) => String(strategy?.stage?.id) === expected);
  }
  // end testable:filterStrategiesByStage

  // testable:parseStrategyIndex
  function parseStrategyIndex(rawText, rawRoot = "https://github.com/ZeroJehovah/ilovecat-battle-sim-docs/raw/main/strategies/") {
    let value;
    try {
      value = JSON.parse(rawText);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`策略索引不是合法 JSON：${detail}`);
    }
    if (!value || value.format !== "ilovecat-strategy-index" || value.version !== 1) {
      throw new Error("策略索引格式必须是 ilovecat-strategy-index 且 version=1。");
    }
    if (!Number.isFinite(Date.parse(value.updatedAt))) throw new Error("策略索引 updatedAt 不是有效日期。");
    if (!value.roster || !Number.isFinite(Date.parse(value.roster.capturedAt))) {
      throw new Error("策略索引缺少有效的 roster.capturedAt。");
    }
    if (!value.roster.levels || typeof value.roster.levels !== "object" || Array.isArray(value.roster.levels)) {
      throw new Error("策略索引 roster.levels 必须是对象。");
    }
    const levels = {};
    for (const [id, level] of Object.entries(value.roster.levels)) {
      if (!/^[a-z0-9]+$/.test(id) || !Number.isInteger(level) || level < 1 || level > 999) {
        throw new Error(`策略索引 roster.levels.${id} 无效。`);
      }
      levels[id] = level;
    }
    if (!Array.isArray(value.strategies)) throw new Error("策略索引 strategies 必须是数组。");
    const ids = new Set();
    const files = new Set();
    const strategies = value.strategies.map((entry, index) => {
      const label = `strategies[${index}]`;
      const id = String(entry?.id ?? "").trim();
      if (!/^[a-z0-9][a-z0-9-]+$/.test(id)) throw new Error(`${label}.id 无效。`);
      if (ids.has(id)) throw new Error(`策略索引 id 重复：${id}`);
      ids.add(id);
      const title = String(entry?.title ?? "").trim();
      const description = String(entry?.description ?? "").trim();
      if (!title || !description) throw new Error(`${label} 缺少标题或描述。`);
      let expiresAt = null;
      if (entry?.expiresAt != null) {
        const rawExpiresAt = String(entry.expiresAt).trim();
        if (!rawExpiresAt || !Number.isFinite(Date.parse(rawExpiresAt))) {
          throw new Error(`${label}.expiresAt 不是有效日期。`);
        }
        expiresAt = rawExpiresAt;
      }
      const file = String(entry?.file ?? "").trim();
      if (!/^[A-Za-z0-9._-]+\.user-strategy\.json$/.test(file)) throw new Error(`${label}.file 无效。`);
      if (files.has(file)) throw new Error(`策略索引文件重复：${file}`);
      files.add(file);
      const rawUrl = String(entry?.rawUrl ?? "");
      if (rawUrl !== rawRoot + file) throw new Error(`${label}.rawUrl 必须指向私有策略库中的同名文件。`);
      const stageId = Number(entry?.stage?.id);
      const stageName = String(entry?.stage?.name ?? "").trim();
      if (!Number.isInteger(stageId) || stageId < 1 || !stageName) throw new Error(`${label}.stage 无效。`);
      if (!Array.isArray(entry?.team) || !entry.team.length) throw new Error(`${label}.team 不能为空。`);
      const team = entry.team.map((cat, catIndex) => {
        const catId = String(cat?.id ?? "").trim();
        const name = String(cat?.name ?? "").trim();
        const level = Number(cat?.level);
        if (!/^[a-z0-9]+$/.test(catId) || !name || !Number.isInteger(level) || level < 1 || level > 999) {
          throw new Error(`${label}.team[${catIndex}] 无效。`);
        }
        // Listing may include upgrade plans; execution checks live game levels.
        return { id: catId, name, level };
      });
      if (new Set(team.map((cat) => cat.id)).size !== team.length) {
        throw new Error(`${label}.team 包含重复猫咪。`);
      }
      const tags = Array.isArray(entry?.tags)
        ? entry.tags.map((tag) => String(tag).trim()).filter(Boolean)
        : [];
      return { id, title, description, expiresAt, file, rawUrl, stage: { id: stageId, name: stageName }, team, tags };
    });
    return {
      format: value.format,
      version: value.version,
      updatedAt: value.updatedAt,
      roster: {
        capturedAt: value.roster.capturedAt,
        note: String(value.roster.note ?? ""),
        levels,
      },
      strategies,
    };
  }
  // end testable:parseStrategyIndex

  // testable:validateIndexedStrategy
  function validateIndexedStrategy(index, entry, strategy) {
    if (!strategy || strategy.format !== "ilovecat-battle-strategy" || ![1, 2].includes(strategy.version)) {
      throw new Error("在线策略格式无效。");
    }
    if (Number(strategy.stageId) !== Number(entry.stage.id)) {
      throw new Error(`在线策略关卡与索引不一致：${strategy.stageId} != ${entry.stage.id}。`);
    }
    const indexedTeam = new Map((entry.team ?? []).map((cat) => [String(cat.id), Number(cat.level)]));
    const actualTeam = new Map((strategy.team ?? []).map((cat) => [String(cat.id), Number(cat.level)]));
    const indexedIds = [...indexedTeam.keys()].sort();
    const actualIds = [...actualTeam.keys()].sort();
    if (indexedIds.join(",") !== actualIds.join(",") || actualTeam.size !== (strategy.team ?? []).length) {
      throw new Error("在线策略配队与索引不一致。");
    }
    for (const [id, level] of indexedTeam) {
      if (actualTeam.get(id) !== level) throw new Error(`在线策略的 ${id} 等级与索引不一致。`);
    }
    return true;
  }
  // end testable:validateIndexedStrategy

  // testable:remoteStrategyRevision
  function remoteStrategyRevision(headers = "") {
    return {
      etag: String(headers ?? "").match(/^etag:[ \t]*([^\r\n]*)/im)?.[1]?.trim() ?? "",
      lastModified: String(headers ?? "").match(/^last-modified:[ \t]*([^\r\n]*)/im)?.[1]?.trim() ?? "",
    };
  }
  // end testable:remoteStrategyRevision

  // testable:strategyRevisionChanged
  function strategyRevisionChanged(previous, current) {
    if (previous?.etag && current?.etag) {
      return previous.etag.replace(/^W\//, "") !== current.etag.replace(/^W\//, "");
    }
    if (previous?.lastModified && current?.lastModified) {
      return previous.lastModified !== current.lastModified;
    }
    return null;
  }
  // end testable:strategyRevisionChanged

  // testable:parseOnlineStrategyCache
  function parseOnlineStrategyCache(raw) {
    const value = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (value?.format !== "ilovecat-online-strategy-cache" || value.version !== 1
      || !Number.isFinite(Date.parse(value.pulledAt))) {
      throw new Error("在线策略缓存格式无效。");
    }
    const index = parseStrategyIndex(JSON.stringify(value.index));
    const documents = {};
    for (const entry of index.strategies) {
      const document = value.documents?.[entry.id];
      if (typeof document?.text !== "string" || !document.text) throw new Error(`策略 ${entry.title} 的缓存详情缺失。`);
      validateIndexedStrategy(index, entry, parseStrategy(document.text));
      documents[entry.id] = { text: document.text, revision: document.revision };
    }
    return { format: value.format, version: value.version, pulledAt: value.pulledAt,
      index, indexRevision: value.indexRevision, documents };
  }
  // end testable:parseOnlineStrategyCache

  // testable:downloadOnlineStrategyCache
  async function downloadOnlineStrategyCache() {
    const response = await requestRemoteResponse(STRATEGY_INDEX_URL);
    const index = parseStrategyIndex(response.text);
    const documents = {};
    // Keep one complete generation, including expired entries; expiry is handled locally.
    for (const entry of index.strategies) {
      const document = await requestRemoteResponse(entry.rawUrl);
      validateIndexedStrategy(index, entry, parseStrategy(document.text));
      documents[entry.id] = { text: document.text, revision: document.revision };
    }
    return { format: "ilovecat-online-strategy-cache", version: 1, pulledAt: new Date().toISOString(),
      index, indexRevision: response.revision, documents };
  }
  // end testable:downloadOnlineStrategyCache

  // testable:checkOnlineStrategyUpdates
  async function checkOnlineStrategyUpdates(cache) {
    const response = await requestRemoteResponse(STRATEGY_INDEX_URL, "HEAD");
    if (!cache) return true;
    const changed = strategyRevisionChanged(cache.indexRevision, response.revision);
    if (changed) return true;
    const revisions = await Promise.all(cache.index.strategies.map(async (entry) => {
      const document = await requestRemoteResponse(entry.rawUrl, "HEAD");
      return strategyRevisionChanged(cache.documents[entry.id]?.revision, document.revision);
    }));
    if (revisions.some((revision) => revision === true)) return true;
    return changed === null || revisions.some((revision) => revision === null) ? null : false;
  }
  // end testable:checkOnlineStrategyUpdates

  // testable:requestRemoteResponse
  async function requestRemoteResponse(url, method = "GET") {
    const gmRequest = typeof GM_xmlhttpRequest === "function"
      ? GM_xmlhttpRequest
      : globalThis.GM?.xmlHttpRequest?.bind(globalThis.GM);
    if (typeof gmRequest === "function") {
      return new Promise((resolve, reject) => {
        gmRequest({
          method,
          url,
          timeout: 20000,
          anonymous: false,
          headers: { Accept: "application/json", "Cache-Control": "no-cache" },
          onload(response) {
            if (response.status >= 200 && response.status < 300 && (method === "HEAD" || response.responseText)) {
              resolve({ text: method === "HEAD" ? "" : response.responseText,
                revision: remoteStrategyRevision(response.responseHeaders) });
              return;
            }
            const hint = [401, 403, 404].includes(response.status)
              ? "请确认当前浏览器已登录有权限访问策略库的 GitHub 账号。"
              : "";
            reject(new Error(`HTTP ${response.status || "未知"}。${hint}`));
          },
          onerror() {
            reject(new Error("网络请求失败。请确认可以在当前浏览器访问 GitHub。"));
          },
          ontimeout() {
            reject(new Error("读取在线策略超时，请稍后重试。"));
          },
        });
      });
    }
    let response;
    try {
      response = await fetch(url, {
        method,
        credentials: "include",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
    } catch {
      throw new Error("浏览器阻止了跨域读取。请使用支持 GM_xmlhttpRequest 的篡改猴，或改用本地 JSON。");
    }
    if (!response.ok) {
      const hint = [401, 403, 404].includes(response.status)
        ? "请确认当前浏览器已登录有权限访问策略库的 GitHub 账号。"
        : "";
      throw new Error(`HTTP ${response.status}。${hint}`);
    }
    return { text: method === "HEAD" ? "" : await response.text(),
      revision: { etag: response.headers.get("etag") ?? "", lastModified: response.headers.get("last-modified") ?? "" } };
  }
  // end testable:requestRemoteResponse

  // testable:normalizeDeployIntervals
  function normalizeDeployIntervals(value = {}) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("policy.deployIntervals must be an object");
    for (const [id, seconds] of Object.entries(value)) {
      if (!id || !Number.isFinite(seconds) || seconds < 0) throw new Error(`policy.deployIntervals.${id} must be non-negative`);
    }
    return { ...value };
  }
  // end testable:normalizeDeployIntervals

  // testable:normalizePolicyPhases
  function normalizePolicyPhases(phases = []) {
    if (!Array.isArray(phases)) throw new Error("policy.phases must be an array");
    const allowed = new Set(["at", "walletTarget", "economyFirst", "automatic", "targetCounts", "priority",
      "fallbackAfter", "fallbackPriority", "autoCannon", "autoCannonAfter", "autoCannonMinTargets", "autoCannonFallbackAfter", "deployIntervals"]);
    let previous = -1;
    return phases.map((phase, index) => {
      const label = `policy.phases[${index}]`;
      if (!phase || typeof phase !== "object" || Array.isArray(phase)) throw new Error(`${label} must be an object`);
      for (const key of Object.keys(phase)) if (!allowed.has(key)) throw new Error(`${label}.${key} is unsupported`);
      if (!Number.isFinite(phase.at) || phase.at < 0 || phase.at <= previous) {
        throw new Error(`${label}.at must be non-negative and strictly increasing`);
      }
      previous = phase.at;
      const normalized = { ...phase };
      if ("deployIntervals" in phase) normalized.deployIntervals = normalizeDeployIntervals(phase.deployIntervals);
      for (const key of ["economyFirst", "automatic", "autoCannon"]) {
        if (key in phase && typeof phase[key] !== "boolean") throw new Error(`${label}.${key} must be a boolean`);
      }
      if ("walletTarget" in phase && (!Number.isInteger(phase.walletTarget) || phase.walletTarget < 1 || phase.walletTarget > 8)) {
        throw new Error(`${label}.walletTarget must be an integer from 1 to 8`);
      }
      for (const key of ["fallbackAfter", "autoCannonAfter", "autoCannonFallbackAfter"]) {
        if (key in phase && (!Number.isFinite(phase[key]) || phase[key] < 0)) throw new Error(`${label}.${key} must be non-negative`);
      }
      if ("autoCannonMinTargets" in phase && (!Number.isInteger(phase.autoCannonMinTargets) || phase.autoCannonMinTargets < 0)) {
        throw new Error(`${label}.autoCannonMinTargets must be a non-negative integer`);
      }
      for (const key of ["priority", "fallbackPriority"]) {
        if (!(key in phase)) continue;
        if (!Array.isArray(phase[key]) || phase[key].some((id) => typeof id !== "string" || !id)) {
          throw new Error(`${label}.${key} must be an array of cat ids`);
        }
        normalized[key] = [...new Set(phase[key])];
      }
      if ("targetCounts" in phase) {
        if (!phase.targetCounts || typeof phase.targetCounts !== "object" || Array.isArray(phase.targetCounts)) {
          throw new Error(`${label}.targetCounts must be an object`);
        }
        for (const [id, count] of Object.entries(phase.targetCounts)) {
          if (!id || !Number.isInteger(count) || count < 0) throw new Error(`${label}.targetCounts.${id} must be a non-negative integer`);
        }
        normalized.targetCounts = { ...phase.targetCounts };
      }
      return normalized;
    });
  }
  // end testable:normalizePolicyPhases

  // testable:applyPolicyPhases
  function applyPolicyPhases(execution, time) {
    const phases = execution.policy.phases ?? [];
    execution.phaseIndex ??= 0;
    while (execution.phaseIndex < phases.length && phases[execution.phaseIndex].at <= time + 1e-9) {
      const { at, ...override } = phases[execution.phaseIndex++];
      Object.assign(execution.policy, override);
    }
  }
  // end testable:applyPolicyPhases

  // testable:parseStrategyDocument
  function parseStrategy(rawText) {
    let value;
    try {
      value = JSON.parse(rawText);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const hint = /unexpected end/i.test(detail)
        ? `（当前内容 ${rawText.length} 个字符；请重新选择完整的策略 JSON 文件或在线策略）`
        : "";
      throw new Error(`策略不是合法 JSON：${detail}${hint}`);
    }
    if (!value || value.format !== STRATEGY_FORMAT || ![1, 2].includes(value.version)) {
      throw new Error(`策略格式必须是 ${STRATEGY_FORMAT}，version 为 1 或 2。`);
    }
    if (!value.policy || typeof value.policy !== "object") throw new Error("策略缺少 policy 对象。");
    const policy = value.policy;
    policy.phases = normalizePolicyPhases(policy.phases);
    policy.deployIntervals = normalizeDeployIntervals(policy.deployIntervals);
    if (value.version === 1 && (policy.phases.length || Object.keys(policy.deployIntervals).length)) throw new Error("分阶段策略必须使用 version=2；请更新执行器并重新加载策略。");
    policy.walletTarget = clampInt(policy.walletTarget ?? 8, 1, 8, "policy.walletTarget");
    policy.economyFirst = policy.economyFirst !== false;
    policy.autoCannon = Boolean(policy.autoCannon);
    policy.autoCannonAfter = policy.autoCannonAfter == null
      ? 0
      : finiteNumber(policy.autoCannonAfter, "policy.autoCannonAfter");
    policy.autoCannonMinTargets = policy.autoCannonMinTargets == null
      ? 0
      : Number(policy.autoCannonMinTargets);
    if (!Number.isInteger(policy.autoCannonMinTargets) || policy.autoCannonMinTargets < 0) {
      throw new Error("policy.autoCannonMinTargets 必须是非负整数。");
    }
    policy.autoCannonFallbackAfter = policy.autoCannonFallbackAfter == null
      ? policy.autoCannonAfter
      : finiteNumber(policy.autoCannonFallbackAfter, "policy.autoCannonFallbackAfter");
    policy.automatic = policy.automatic !== false;
    policy.strictTimeline = Boolean(policy.strictTimeline);
    policy.timelineTolerance = policy.timelineTolerance == null
      ? 0.25
      : finiteNumber(policy.timelineTolerance, "policy.timelineTolerance");
    policy.actionGap = policy.actionGap == null
      ? ACTION_GAP_MS / 1000
      : finiteNumber(policy.actionGap, "policy.actionGap");
    policy.openers = stringArray(policy.openers ?? [], "policy.openers");
    policy.priority = stringArray(policy.priority ?? [], "policy.priority");
    policy.fallbackPriority = stringArray(policy.fallbackPriority ?? [], "policy.fallbackPriority");
    policy.deploySequence = repeatedStringArray(policy.deploySequence ?? [], "policy.deploySequence");
    policy.fallbackAfter = policy.fallbackAfter == null
      ? Number.POSITIVE_INFINITY
      : finiteNumber(policy.fallbackAfter, "policy.fallbackAfter");
    policy.targetCounts ??= {};
    if (!policy.targetCounts || typeof policy.targetCounts !== "object" || Array.isArray(policy.targetCounts)) {
      throw new Error("policy.targetCounts 必须是对象。");
    }
    for (const [id, count] of Object.entries(policy.targetCounts)) {
      if (!Number.isInteger(count) || count < 0) throw new Error(`policy.targetCounts.${id} 必须是非负整数。`);
    }
    policy.actions = Array.isArray(policy.actions) ? policy.actions : [];
    policy.actions = policy.actions.map((action, index) => {
      const at = finiteNumber(action?.at, `policy.actions[${index}].at`);
      const type = String(action?.type ?? "");
      if (!["deploy", "wallet", "cannon", "wait"].includes(type)) {
        throw new Error(`policy.actions[${index}].type 不支持：${type}`);
      }
      if (type === "deploy" && !action?.id) throw new Error(`policy.actions[${index}] 缺少猫 id。`);
      return { at, type, ...(action.id ? { id: String(action.id) } : {}) };
    }).sort((left, right) => left.at - right.at);
    if (value.stageId != null) {
      value.stageId = Number(value.stageId);
      if (!Number.isFinite(value.stageId)) throw new Error("stageId 必须是数字。");
    }
    if (value.team != null) {
      if (!Array.isArray(value.team)) throw new Error("team 必须是数组。");
      value.team = value.team.map((entry, index) => ({
        id: String(entry?.id ?? ""),
        level: clampInt(entry?.level, 1, 999, `team[${index}].level`),
      }));
    }
    if (value.items != null) value.items = stringArray(value.items, "items");
    const referenced = [
      ...policy.openers,
      ...policy.priority,
      ...policy.fallbackPriority,
      ...policy.deploySequence,
      ...Object.keys(policy.targetCounts),
      ...policy.actions.map((action) => action.id).filter(Boolean),
      ...Object.keys(policy.deployIntervals ?? {}),
      ...(policy.phases ?? []).flatMap((phase) => [...Object.keys(phase.targetCounts ?? {}), ...Object.keys(phase.deployIntervals ?? {}),
        ...(phase.priority ?? []), ...(phase.fallbackPriority ?? [])]),
    ];
    if (value.team) {
      const ids = new Set(value.team.map((entry) => entry.id));
      const missing = [...new Set(referenced)].filter((id) => !ids.has(id));
      if (missing.length) throw new Error(`策略引用了不在 team 中的猫：${missing.join(", ")}`);
    }
    return value;
  }
  // end testable:parseStrategyDocument

  function stringArray(value, label) {
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
      throw new Error(`${label} 必须是字符串数组。`);
    }
    return [...new Set(value)];
  }

  function repeatedStringArray(value, label) {
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
      throw new Error(`${label} 必须是字符串数组。`);
    }
    return value.map((item) => item.trim()).filter(Boolean);
  }

  function clampInt(value, min, max, label) {
    const number = Number(value);
    if (!Number.isInteger(number) || number < min || number > max) {
      throw new Error(`${label} 必须是 ${min}–${max} 的整数。`);
    }
    return number;
  }

  function finiteNumber(value, label) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) throw new Error(`${label} 必须是非负有限数。`);
    return number;
  }

  async function validateFromUi() {
    clearStrategySummary();
    ui.itemWarning.hidden = true;
    ui.itemWarning.textContent = "";
    if (!activeStrategyText) {
      const results = [{ type: "error", text: "请先选择在线策略或本地 JSON 文件。" }];
      setValidationResults(results);
      return { strategy: null, active: null, prep: null, results, valid: false };
    }
    let strategy;
    try {
      strategy = parseStrategy(activeStrategyText);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const results = [{ type: "error", text: `JSON 解析失败：${detail}` }];
      setValidationResults(results);
      return { strategy: null, active: null, prep: null, results, valid: false };
    }
    const runtime = findBattleRuntime();
    const initialActive = isActiveRuntime(runtime) ? runtime : { context: null, snapshot: null };
    const initialPrep = initialActive.context ? null : findPreparationRuntime(strategy);
    const display = await resolveStrategyDisplay(strategy, initialActive, initialPrep);
    // Resolving catalog names and stages can yield to the event loop. A squad
    // switch in the preparation dialog may finish during that time, so validate
    // against the current React tree and selected squad instead of the earlier
    // snapshot.
    const currentRuntime = findBattleRuntime();
    const active = isActiveRuntime(currentRuntime) ? currentRuntime : { context: null, snapshot: null };
    const prep = active.context ? null : findPreparationRuntime(strategy);
    activeStrategyCats = display.cats;
    renderStrategySummary(buildStrategySummary(strategy, display.stageName, display.cats));
    const results = buildUiValidationResults(strategy, active, prep, display.cats, ITEM_NAMES);
    if (selectedOnlineStrategyId) {
      const entry = onlineStrategyIndex?.strategies.find((item) => item.id === selectedOnlineStrategyId);
      if (!entry) {
        results.splice(1, 0, { type: "error", text: "在线策略已从有效索引移除，请刷新策略列表后重新选择。" });
      } else if (isStrategyExpired(entry)) {
        results.splice(1, 0, { type: "error", text: "在线策略已过期，请刷新策略列表后重新选择。" });
      } else {
        try {
          validateIndexedStrategy(onlineStrategyIndex, entry, strategy);
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          results.splice(1, 0, { type: "error", text: `在线策略与索引校验失败：${detail}` });
        }
      }
    }
    const actionGap = Number(strategy.policy?.actionGap ?? ACTION_GAP_MS / 1000);
    if (Math.abs(actionGap - ACTION_GAP_MS / 1000) > 1e-9) {
      results.splice(1, 0, {
        type: "warning",
        text: `策略 actionGap=${actionGap}s，执行器固定 ${ACTION_GAP_MS}ms，节奏会不一致。`,
      });
    }
    setValidationResults(results);
    updateItemWarning(strategy, prep, Boolean(active.context));
    return {
      strategy,
      active,
      prep,
      results,
      valid: !results.some((result) => result.type === "error"),
    };
  }

  function isActiveRuntime(runtime) {
    return Boolean(runtime.context && runtime.snapshot && runtime.snapshot.result === "playing");
  }

  function namesForStrategy(_strategy, runtime, prep) {
    const names = new Map();
    for (const [id, name] of prep?.names ?? []) names.set(id, name);
    for (const entry of prep?.team ?? []) names.set(entry.id, entry.name);
    for (const entry of runtime?.context?.team ?? []) names.set(entry.id, entry.name);
    return names;
  }

  async function resolveStrategyDisplay(strategy, active, prep) {
    const cats = new Map();
    for (const entry of prep?.team ?? []) {
      cats.set(entry.id, { name: String(entry.name ?? ""), tier: String(entry.tier ?? "") });
    }
    for (const entry of active?.context?.team ?? []) {
      cats.set(entry.id, { name: String(entry.name ?? ""), tier: String(entry.tier ?? "") });
    }
    let catalog = stageOptions?.catalog;
    let entries = stageOptions?.entries;
    if (!catalog || !entries) {
      try {
        const sources = await loadStageSources();
        catalog = sources.catalog;
        entries = buildStageEntries(catalog, sources.endless, sources.raid, sources.state?.daily);
      } catch {
        entries = [];
      }
    }
    for (const cat of catalog?.cats ?? []) {
      cats.set(String(cat.id), { name: String(cat.name ?? ""), tier: String(cat.tier ?? "") });
    }
    const matchingStage = strategy.stageId == null
      ? null
      : entries?.find((entry) => Number(entry.stage.id) === Number(strategy.stageId));
    const stageName = String(strategy.stage?.name ?? "").trim()
      || matchingStage?.stage.name
      || prep?.stage?.name
      || active?.context?.stageName
      || "";
    return { cats, stageName };
  }

  // testable:buildStrategySummary
  function buildStrategySummary(strategy, stageName, cats = new Map()) {
    const team = Array.isArray(strategy.team) ? strategy.team : [];
    const resolveCat = (entry) => {
      const cat = cats.get(String(entry.id));
      const name = typeof cat === "string" ? cat : cat?.name;
      return name ? {
        name: String(name),
        level: Number(entry.level),
        tier: typeof cat === "string" ? "" : String(cat?.tier ?? ""),
      } : null;
    };
    return {
      name: String(strategy.name ?? "").trim(),
      stage: String(stageName ?? "").trim(),
      team: sortCatsByTier(team.map(resolveCat).filter(Boolean)),
    };
  }
  // end testable:buildStrategySummary

  // testable:buildUiValidationResults
  function buildUiValidationResults(strategy, active, prep, cats = new Map(), itemLabels = {}) {
    const results = [{ type: "success", text: "JSON 解析成功。" }];
    const team = Array.isArray(strategy.team) ? strategy.team : [];
    const levels = new Map(team.map((entry) => [String(entry.id), Number(entry.level)]));
    const policy = strategy.policy ?? {};
    const referenced = new Set(team.map((entry) => String(entry.id)));
    for (const key of ["openers", "priority", "fallbackPriority", "deploySequence"]) {
      for (const id of Array.isArray(policy[key]) ? policy[key] : []) referenced.add(String(id));
    }
    for (const id of Object.keys(policy.targetCounts ?? {})) referenced.add(String(id));
    for (const action of Array.isArray(policy.actions) ? policy.actions : []) {
      if (action?.id) referenced.add(String(action.id));
    }
    for (const id of Object.keys(policy.deployIntervals ?? {})) referenced.add(String(id));
    for (const phase of policy.phases ?? []) {
      for (const id of [...Object.keys(phase.targetCounts ?? {}), ...Object.keys(phase.deployIntervals ?? {}), ...(phase.priority ?? []), ...(phase.fallbackPriority ?? [])]) referenced.add(String(id));
    }
    const catName = (id) => {
      const cat = cats.get(String(id));
      const name = typeof cat === "string" ? cat : cat?.name;
      return name ? String(name) : "";
    };
    const describeCat = (id) => {
      const name = catName(id);
      const level = levels.get(String(id));
      return name ? (Number.isFinite(level) ? name + "(" + level + ")" : name) : "";
    };
    const itemName = (id) => itemLabels[id] || String(id);
    const stageResults = () => {
      if (active?.context) {
        const expectedId = strategy.stageId;
        const actualId = active.context.stageId;
        if (expectedId != null && Number(expectedId) !== Number(actualId)) {
          const expected = strategy.stage?.name || "id " + expectedId;
          const actual = active.context.stageName || "id " + actualId;
          return [{ type: "error", text: "关卡不符：策略为「" + expected + "」，当前为「" + actual + "」。" }];
        }
        return [{ type: "success", text: "关卡匹配。" }];
      }
      if (prep?.stageMatch === false) {
        const stageCheck = validatePreparationStage(strategy, prep);
        return [{ type: "error", text: stageCheck.messages[0] }];
      }
      return [{ type: "success", text: "关卡匹配。" }];
    };
    const teamResults = (actualTeam) => {
      const actual = new Map((actualTeam ?? []).map((entry) => [String(entry.id), entry]));
      const missing = [...referenced].filter((id) => !actual.has(id));
      const output = [];
      if (missing.length) {
        const names = missing.map((id) => describeCat(id) || "未知猫咪");
        output.push({ type: "error", text: "配队不符：当前编队缺少 " + names.join("、") + "。" });
      } else if (referenced.size) {
        output.push({ type: "success", text: "配队匹配。" });
      } else {
        output.push({ type: "success", text: "策略未限定配队。" });
      }
      const insufficientLevels = team.filter((entry) => {
        return actual.has(String(entry.id)) && !(Number(actual.get(String(entry.id)).level) >= Number(entry.level));
      });
      if (insufficientLevels.length) {
        const details = insufficientLevels.map((entry) => {
          const name = catName(entry.id) || "未知猫咪";
          return name + " 最低需要 " + entry.level + "，当前 " + (actual.get(String(entry.id)).level ?? "未知");
        });
        output.push({ type: "error", text: "等级未达要求：" + details.join("；") + "。" });
      }
      return output;
    };
    const battleItemResults = () => {
      const expected = new Set((Array.isArray(strategy.items) ? strategy.items : []).map(String));
      const actual = new Set((active?.context?.items ?? []).map((item) => {
        return typeof item === "string" ? item : String(item?.id ?? "");
      }).filter(Boolean));
      const missing = [...expected].filter((id) => !actual.has(id));
      if (missing.length) {
        return [{ type: "error", text: "道具不足：当前战斗未携带 " + missing.map(itemName).join("、") + "。" }];
      }
      const extra = [...actual].filter((id) => !expected.has(id));
      if (extra.length) {
        return [{ type: "warning", text: "额外道具：" + extra.map(itemName).join("、") + "。" }];
      }
      return [{ type: "success", text: expected.size ? "道具匹配。" : "无需消耗品。" }];
    };
    const preparationItemResults = () => {
      const expected = new Set((Array.isArray(strategy.items) ? strategy.items : []).map(String));
      const entries = new Map((prep?.items ?? []).map((item) => [String(item.id), item]));
      const unavailable = [...expected].filter((id) => {
        const item = entries.get(id);
        return !item || Number(item.count) <= 0;
      });
      if (unavailable.length) {
        return [{ type: "error", text: "道具不足：" + unavailable.map(itemName).join("、") + "。" }];
      }
      const selected = new Set([...entries.values()]
        .filter((item) => item.selected)
        .map((item) => String(item.id)));
      const missingSelected = [...expected].filter((id) => !selected.has(id));
      const extraSelected = [...selected].filter((id) => !expected.has(id));
      const changes = [];
      if (missingSelected.length) changes.push("未勾选 " + missingSelected.map(itemName).join("、"));
      if (extraSelected.length) changes.push("多选 " + extraSelected.map(itemName).join("、"));
      if (changes.length) {
        return [{ type: "warning", text: "道具待调整：" + changes.join("；") + "；开始执行时会自动处理。" }];
      }
      return [{ type: "success", text: expected.size ? "道具充足且已勾选。" : "无需消耗品。" }];
    };
    if (active?.context) {
      results.push(...stageResults());
      results.push(...teamResults(active.context.team));
      results.push(...battleItemResults());
    } else if (prep) {
      results.push(...stageResults());
      results.push(...teamResults(prep.team));
      results.push(...preparationItemResults());
    } else {
      results.push({ type: "warning", text: "当前未处于战斗准备界面。" });
      return results;
    }
    if (!results.some((result) => result.type === "error")) {
      results.push({ type: "success", text: "校验通过。" });
    }
    return results;
  }
  // end testable:buildUiValidationResults

  // testable:validateStrategy
  function validateStrategy(strategy, runtime, names = null) {
    const messages = [`策略：${strategy.name || "未命名"}`];
    const nameMap = names ?? new Map((runtime.context?.team ?? []).map((entry) => [entry.id, entry.name]));
    const describe = (id) => `${id} ${nameMap.get(id) || ""}`.trim();
    if (Math.abs(Number(strategy.policy?.actionGap ?? ACTION_GAP_MS / 1000) - ACTION_GAP_MS / 1000) > 1e-9) {
      messages.push(`警告：策略 actionGap=${strategy.policy.actionGap}s，执行器固定 ${ACTION_GAP_MS}ms，节奏会不一致。`);
    }
    let hasError = false;
    if (!runtime.context) {
      messages.push("提示：当前没有进行中的战斗；请先配置队伍、道具并开始战斗。");
      return messages;
    }
    if (strategy.stageId != null && Number(strategy.stageId) !== Number(runtime.context.stageId)) {
      messages.push(`错误：策略关卡是 ${strategy.stageId}，当前战斗是 ${runtime.context.stageId}。`);
      hasError = true;
    } else {
      messages.push(`关卡：${runtime.context.stageId}`);
    }
    const actualIds = new Set(runtime.context.team.map((entry) => entry.id));
    const policy = strategy.policy;
    const referenced = new Set([
      ...policy.openers,
      ...policy.priority,
      ...policy.fallbackPriority,
      ...policy.deploySequence,
      ...Object.keys(policy.targetCounts),
      ...policy.actions.map((action) => action.id).filter(Boolean),
      ...Object.keys(policy.deployIntervals ?? {}),
      ...(policy.phases ?? []).flatMap((phase) => [...Object.keys(phase.targetCounts ?? {}), ...Object.keys(phase.deployIntervals ?? {}),
        ...(phase.priority ?? []), ...(phase.fallbackPriority ?? [])]),
    ]);
    const missingFromBattle = [...referenced].filter((id) => !actualIds.has(id));
    if (missingFromBattle.length) {
      messages.push(`错误：当前战斗队伍缺少策略引用的 ${missingFromBattle.map(describe).join("、")}。`);
      hasError = true;
    }
    if (strategy.team) {
      const missing = strategy.team.filter((entry) => !actualIds.has(entry.id));
      if (missing.length) {
        messages.push(`错误：当前队伍缺少 ${missing.map((entry) => describe(entry.id)).join("、")}。`);
        hasError = true;
      }
      const actualLevels = new Map(runtime.context.team.map((entry) => [entry.id, entry.level]));
      const insufficientLevels = strategy.team.filter((entry) => actualIds.has(entry.id) && !(Number(actualLevels.get(entry.id)) >= Number(entry.level)));
      if (insufficientLevels.length) {
        messages.push(`错误：等级未达要求：${insufficientLevels.map((entry) => `${describe(entry.id)} 最低需要 ${entry.level}，当前 ${actualLevels.get(entry.id) ?? "未知"}`).join("；")}。`);
        hasError = true;
      }
    }
    if (strategy.items) {
      const actualItems = new Set((runtime.context.items ?? []).map((item) => typeof item === "string" ? item : item.id));
      const expectedItems = new Set(strategy.items);
      const missing = [...expectedItems].filter((item) => !actualItems.has(item));
      const extra = [...actualItems].filter((item) => !expectedItems.has(item));
      if (missing.length || extra.length) {
        messages.push(`警告：战斗道具不一致。缺少 ${missing.map((id) => `${id} ${ITEM_NAMES[id] || ""}`.trim()).join("、") || "无"}；多出 ${extra.map((id) => `${id} ${ITEM_NAMES[id] || ""}`.trim()).join("、") || "无"}。`);
      }
    }
    messages.push(hasError ? "校验失败。" : "校验通过；执行器仍需在战斗进行中运行。");
    return messages;
  }
  // end testable:validateStrategy

  function findPreparationRuntime(strategy) {
    const stageName = typeof strategy.stage?.name === "string" ? strategy.stage.name.trim() : "";
    if (!stageName && strategy.stageId == null) return null;
    const dialogs = [...pageDocument.querySelectorAll('[role="dialog"], .snowapi-dialog-content')];
    const seen = new Set();
    let candidate = null;
    for (const dialog of dialogs) {
      if (seen.has(dialog) || !(dialog.offsetWidth || dialog.offsetHeight)) continue;
      seen.add(dialog);
      const title = dialog.querySelector('[data-slot="dialog-title"], h2')?.textContent?.trim() || "";
      const startButton = [...dialog.querySelectorAll("button")].find((button) => {
        if (button.disabled || !(button.offsetWidth || button.offsetHeight)) return false;
        return /^(?:开始战斗|開始戰鬥|开始挑战|開始挑戰)$/.test(button.innerText.trim());
      });
      if (!startButton) continue;
      const meta = readPreparationMeta(startButton, dialog, title);
      if (!meta) continue;
      const runtime = { dialog, startButton, ...meta, stageMatch: true };
      const hasStageId = meta.stage?.id != null && strategy.stageId != null;
      if (hasStageId) {
        if (Number(meta.stage.id) === Number(strategy.stageId)) return runtime;
      } else {
        const titleMatches = matchesStageTitle(title, stageName);
        const metaNameMatches = meta.stage?.name ? matchesStageTitle(meta.stage.name, stageName) : false;
        if (titleMatches || metaNameMatches) return runtime;
      }
      candidate ??= { ...runtime, stageMatch: false };
    }
    // No match: keep the first usable preparation dialog so validation can
    // report exactly which stage is open instead of only "not found".
    return candidate;
  }

  // testable:matchesStageTitle
  function matchesStageTitle(title, stageName) {
    const variants = {
      頭: "头", 長: "长", 無: "无", 盡: "尽", 關: "关", 戰: "战", 週: "周", 點: "点",
      擊: "击", 護: "护", 衛: "卫", 級: "级", 隊: "队", 動: "动", 風: "风", 電: "电",
      雲: "云", 霧: "雾", 蝕: "蚀", 終: "终", 夢: "梦", 鋒: "锋", 衝: "冲", 櫻: "樱",
      鐵: "铁", 貓: "猫", 鳳: "凤", 龍: "龙",
    };
    const normalize = (value) => String(value ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[頭長無盡關戰週點擊護衛級隊動風電雲霧蝕終夢鋒衝櫻鐵貓鳳龍]/g, (char) => variants[char] ?? char);
    const normalizedTitle = normalize(title);
    const normalizedName = normalize(stageName);
    if (!normalizedTitle || !normalizedName) return false;
    if (normalizedTitle === normalizedName) return true;
    return ["·", "・", "-", "—", ":"].some((separator) => {
      return normalizedTitle.endsWith(`${separator} ${normalizedName}`) ||
        normalizedTitle.endsWith(`${separator}${normalizedName}`);
    });
  }
  // end testable:matchesStageTitle

  // testable:readPreparationStage
  function readPreparationStage(props, title, hookStage = null) {
    const candidates = [];
    const push = (value) => {
      if (!value || typeof value !== "object" || value.id == null || typeof value.name !== "string") return;
      const id = Number(value.id);
      const name = value.name.trim();
      if (!Number.isFinite(id) || !name) return;
      candidates.push({ id, name });
    };
    push(props?.selected);
    push(props?.stage);
    push(props?.currentStage);
    push(hookStage);
    const catalogStages = props?.catalog?.stages;
    if (Array.isArray(catalogStages) && title) {
      for (const stage of catalogStages) {
        if (stage && typeof stage.name === "string" && matchesStageTitle(title, stage.name)) push(stage);
      }
    }
    if (!candidates.length) return null;
    const normalizedTitle = String(title ?? "");
    return candidates.find((stage) => matchesStageTitle(title, stage.name) || normalizedTitle.includes(stage.name)) || candidates[0];
  }
  // end testable:readPreparationStage

  // testable:preparationTeamIds
  function preparationTeamIds(props, dialog) {
    const squads = [...dialog.querySelectorAll("button")].filter((button) => {
      return /^(?:编队|Squad|Team)\s*\d+$/i.test(button.innerText.trim());
    });
    const selectedSquad = squads.find((button) => button.getAttribute("aria-pressed") === "true");
    const selectedIndex = selectedSquad ? squads.indexOf(selectedSquad) : -1;
    const state = props.state ?? {};
    const candidates = [selectedIndex, Number(props.activeTeam), Number(state.active_team)];
    const teams = state.teams;
    for (const index of new Set(candidates)) {
      if (Number.isInteger(index) && index >= 0 && Array.isArray(teams?.[index])) {
        return teams[index].map(String);
      }
    }
    if (Array.isArray(props.team)) return props.team.map(String);
    return Array.isArray(state.team) ? state.team.map(String) : [];
  }
  // end testable:preparationTeamIds

  function readPreparationMeta(startButton, dialog, title) {
    const fiberKey = Object.keys(startButton).find((key) => key.startsWith("__reactFiber$"));
    if (!fiberKey) return null;
    let fiber = startButton[fiberKey];
    let props = null;
    let stage = null;
    let depth = 0;
    while (fiber && depth++ < 45) {
      const candidate = fiber.memoizedProps;
      if (candidate && typeof candidate === "object" &&
          candidate.catalog && candidate.state &&
          Array.isArray(candidate.team) && typeof candidate.onStart === "function") {
        props = candidate;
        stage = readPreparationStage(candidate, title, readStageFromFiber(fiber, title));
        break;
      }
      fiber = fiber.return;
    }
    if (!props) return null;

    const cats = new Map((props.catalog.cats ?? []).map((cat) => [String(cat.id), cat]));
    const names = new Map([...cats].map(([id, cat]) => [id, String(cat?.name ?? id)]));
    const units = new Map((props.state.units ?? []).map((unit) => [String(unit.cat_id), unit]));
    const selectedTeam = preparationTeamIds(props, dialog);
    const team = selectedTeam.map((id, slot) => {
      const key = id;
      const cat = cats.get(key);
      const unit = units.get(key);
      return {
        slot,
        id: key,
        name: String(cat?.name ?? key),
        tier: String(cat?.tier ?? ""),
        level: unit?.level == null ? null : Number(unit.level),
      };
    });
    const items = [...dialog.querySelectorAll("label.cat-battle-item-pick")].map((label) => {
      const input = label.querySelector('input[type="checkbox"]');
      const src = label.querySelector("img")?.getAttribute("src") || "";
      const id = (src.match(/item-([a-z0-9_]+)\.webp/i) ?? [])[1] || "";
      const countText = [...label.querySelectorAll("span")].at(-1)?.textContent || "";
      const count = Number((countText.match(/×\s*(\d+)/) ?? [])[1] ?? 0);
      return {
        id,
        name: label.querySelector(".font-medium")?.textContent?.trim() || id,
        count,
        selected: Boolean(input?.checked),
        input,
      };
    }).filter((item) => item.id);
    return {
      title,
      team,
      items,
      names,
      stage,
      starting: Boolean(props.starting),
    };
  }

  function readStageFromFiber(fiber, title) {
    const candidates = [];
    let hook = fiber.memoizedState;
    let index = 0;
    while (hook && index++ < 160) {
      const value = hook.memoizedState;
      if (value && typeof value === "object" && value.id != null && value.name && Array.isArray(value.waves)) {
        candidates.push({ id: Number(value.id), name: String(value.name) });
      }
      hook = hook.next;
    }
    if (!candidates.length) return null;
    return candidates.find((stage) => matchesStageTitle(title, stage.name) || String(title).includes(stage.name)) || candidates[0];
  }

  // testable:validatePreparationStage
  function validatePreparationStage(strategy, prep) {
    if (prep.stageMatch !== false) {
      return {
        hasError: false,
        messages: prep.stage?.id != null ? [`关卡：${prep.stage.name}（id ${prep.stage.id}）`] : [],
      };
    }
    const expected = strategy.stageId != null
      ? `id ${strategy.stageId}`
      : `「${strategy.stage?.name ?? ""}」`;
    const actual = prep.stage
      ? `「${prep.stage.name}」（id ${prep.stage.id}）`
      : `「${prep.title}」`;
    return {
      hasError: true,
      messages: [`错误：当前准备界面是 ${actual}，与策略关卡 ${expected} 不符。`],
    };
  }
  // end testable:validatePreparationStage

  function updateItemWarning(strategy, prep, inBattle = false) {
    const ids = Array.isArray(strategy.items) ? strategy.items.map(String) : [];
    const selectedExtras = prep?.items.filter((item) => item.selected && !ids.includes(item.id)) ?? [];
    if (!ids.length) {
      if (selectedExtras.length) {
        ui.itemWarning.hidden = false;
        ui.itemWarning.textContent = `策略未要求消耗品，但准备界面已勾选：${selectedExtras.map((item) => item.name).join("、")}。校验会阻拦，自动勾选会取消这些选择。`;
      } else {
        ui.itemWarning.hidden = true;
        ui.itemWarning.textContent = "";
      }
      return;
    }

    const detail = ids.map((id) => {
      const item = prep?.items.find((entry) => entry.id === id);
      const label = item?.name || ITEM_NAMES[id] || id;
      if (!item) return `${label}（准备界面未找到）`;
      return `${label}（${item.count <= 0 ? "库存不足" : `库存 ${item.count}`}${item.selected ? "，已勾选" : "，未勾选"}）`;
    });
    const lacking = ids.some((id) => {
      const item = prep?.items.find((entry) => entry.id === id);
      return !item || item.count <= 0;
    });
    const action = inBattle
      ? "当前已在战斗中，无法更改道具选择。"
      : lacking
        ? "库存不足，脚本会阻断开战；自动勾选也无法继续。"
        : "开始执行时会按策略自动勾选/取消。";
    ui.itemWarning.hidden = false;
    ui.itemWarning.textContent = `本策略要求消耗：${detail.join("、")}。${action}`;
  }

  async function selectPreparationItems(strategy, prep) {
    const expected = new Set((Array.isArray(strategy.items) ? strategy.items : []).map(String));
    const missing = [...expected].filter((id) => !prep.items.some((item) => item.id === id));
    if (missing.length) {
      throw new Error(`准备界面没有策略所需消耗品：${missing.map((id) => `${id} ${ITEM_NAMES[id] || ""}`.trim()).join("、")}。`);
    }
    const changes = [];
    for (const item of prep.items) {
      const shouldSelect = expected.has(item.id);
      if (shouldSelect && item.count <= 0) {
        throw new Error(`消耗品库存不足：${item.name}（${item.id}）。`);
      }
      if (item.selected === shouldSelect) continue;
      if (!item.input || item.input.disabled) {
        throw new Error(`消耗品无法勾选：${item.name}（${item.id}），库存 ${item.count}。`);
      }
      item.input.click();
      changes.push(`${shouldSelect ? "勾选" : "取消"} ${item.name}`);
    }
    if (!changes.length) return prep;

    let current = prep;
    for (let attempt = 0; attempt < 6; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 60));
      current = findPreparationRuntime(strategy) ?? current;
      const selected = new Set(current.items.filter((item) => item.selected).map((item) => item.id));
      if (selected.size === expected.size && [...expected].every((id) => selected.has(id))) return current;
    }
    throw new Error(`道具勾选后未能确认准备界面状态；已执行：${changes.join("、")}。`);
  }

  async function startFromUi() {
    const validation = await validateFromUi();
    updateLocalFileValidationStatus(validation);
    if (!validation.strategy || !validation.valid) return;
    let { strategy, active, prep, results } = validation;

    if (active.context) {
      startExecutor(strategy, active);
      return;
    }

    if (!ui.autoStart.checked) {
      appendValidationError(results, "当前没有进行中的战斗。勾选“自动开始战斗”，或先手动开始战斗。");
      return;
    }

    if (!prep) {
      appendValidationError(results, "没有找到可用的“出战”准备界面。请先打开策略对应的关卡准备界面。");
      return;
    }

    try {
      await selectPreparationItems(strategy, prep);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      appendValidationError(results, detail);
      return;
    }

    const preparedValidation = await validateFromUi();
    updateLocalFileValidationStatus(preparedValidation);
    if (!preparedValidation.strategy || !preparedValidation.valid) return;
    ({ strategy, active, prep, results } = preparedValidation);
    if (active.context) {
      startExecutor(strategy, active);
      return;
    }
    if (!prep) {
      appendValidationError(results, "战斗准备界面在校验期间已关闭，请重新打开后重试。");
      return;
    }

    const speedChoice = parseSpeedChoice(ui.runSpeed.value);
    if (ui.silentRun.checked) hideWorkbench("run");
    stopExecutor("", false);
    speedRestoreToken++;
    executor = {
      strategy,
      policy: { ...strategy.policy },
      context: null,
      expectedStageId: Number(strategy.stageId),
      waitingForBattle: true,
      waitStartedAt: performance.now(),
      actionIndex: 0,
      sequenceIndex: 0,
      phaseIndex: 0,
      lastDeployAt: {},
      opened: new Set(),
      nextActionAt: 0,
      lastStatus: "",
      lastTime: 0,
      staleSince: performance.now(),
      moneyHistory: [],
      autoSpeedTarget: 1,
      autoSpeedEta: null,
      autoSpeedRaised: speedChoice !== "auto" && speedChoice !== 1,
      autoSpeedStuckSince: 0,
      autoSpeedMissingSince: 0,
      timer: null,
      stopped: false,
    };
    ui.run.disabled = true;
    executor.timer = setTimeout(executeTick, 0);
    setRunStatus("校验通过，正在点击“开始战斗”…");
    setStoredBattleSpeed(speedChoice === "auto" ? 1 : speedChoice);
    prep.startButton.click();
  }

  function appendValidationError(results, message) {
    setValidationResults([
      ...results.filter((result) => result.text !== "校验通过。"),
      { type: "error", text: message },
    ]);
  }

  function startExecutor(strategy, runtime) {
    if (ui.silentRun.checked) hideWorkbench("run");
    stopExecutor("", false);
    speedRestoreToken++;
    const speedChoice = parseSpeedChoice(ui.runSpeed.value);
    executor = {
      strategy,
      policy: { ...strategy.policy },
      context: runtime.context,
      expectedStageId: Number(strategy.stageId),
      waitingForBattle: false,
      actionIndex: 0,
      sequenceIndex: 0,
      phaseIndex: 0,
      lastDeployAt: {},
      opened: new Set(),
      nextActionAt: 0,
      lastStatus: "",
      lastTime: runtime.snapshot.time,
      staleSince: performance.now(),
      moneyHistory: [],
      autoSpeedTarget: 1,
      autoSpeedEta: null,
      autoSpeedRaised: speedChoice !== "auto" && speedChoice !== 1,
      autoSpeedStuckSince: 0,
      autoSpeedMissingSince: 0,
      timer: null,
      stopped: false,
    };
    ui.run.disabled = true;
    executor.timer = setTimeout(executeTick, 0);
    setRunStatus("运行中：等待战斗快照…");
    syncStrategyControls();
  }

  function stopExecutor(message, updateStatus = true) {
    const raised = Boolean(executor?.autoSpeedRaised);
    const token = ++speedRestoreToken;
    if (executor?.timer) clearTimeout(executor.timer);
    if (executor) executor.stopped = true;
    executor = null;
    ui.run.disabled = false;
    syncStrategyControls();
    if (raised) {
      setStoredBattleSpeed(1);
      restoreSpeedTo1(token);
    }
    if (message && updateStatus) setRunStatus(message);
  }

  async function restoreSpeedTo1(token) {
    for (let attempt = 0; attempt < 4; attempt++) {
      if (token !== speedRestoreToken) return;
      const button = findBattleSpeedButton();
      const current = readBattleSpeedNumber();
      if (!button || button.disabled || current == null || current === 1) return;
      button.click();
      await new Promise((resolve) => setTimeout(resolve, ACTION_GAP_MS));
    }
  }

  function parseSelectedStrategy() {
    if (!activeStrategyText) throw new Error("请先选择在线策略或本地 JSON 文件。");
    const strategy = parseStrategy(activeStrategyText);
    if (selectedOnlineStrategyId) {
      const entry = onlineStrategyIndex?.strategies.find((item) => item.id === selectedOnlineStrategyId);
      if (!entry) throw new Error("在线策略已从有效索引移除，请刷新策略列表后重新选择。");
      if (isStrategyExpired(entry)) throw new Error("在线策略已过期，请刷新策略列表后重新选择。");
      validateIndexedStrategy(onlineStrategyIndex, entry, strategy);
    }
    return strategy;
  }

  function armAutoExecute() {
    if (executor) {
      setRunStatus("执行器已在运行，请先停止。", true);
      return;
    }
    let strategy;
    try {
      strategy = parseSelectedStrategy();
    } catch (error) {
      setRunStatus(error instanceof Error ? error.message : String(error), true);
      return;
    }
    cancelAutoExecution("", false);
    autoExecution = {
      strategy,
      onlineStrategyId: selectedOnlineStrategyId || "",
      baseline: captureAutoExecutionBaseline(),
      armedAt: performance.now(),
      timer: null,
    };
    hideWorkbench("auto");
    setRunStatus("自动执行待命：进入符合策略的新战斗后将自动开始。");
    syncStrategyControls();
    autoExecution.timer = setTimeout(pollAutoExecution, LOOP_MS);
  }

  function captureAutoExecutionBaseline() {
    const screens = new Map();
    const seeds = new Set();
    for (const screen of pageDocument.querySelectorAll(".cat-battle-screen")) {
      const runtime = readBattleRuntime(screen);
      if (!runtime.context || runtime.snapshot?.result !== "playing") continue;
      if (runtime.context.seed != null) seeds.add(runtime.context.seed);
      screens.set(screen, {
        time: Number(runtime.snapshot.time ?? 0),
        seed: runtime.context.seed ?? null,
      });
    }
    return { screens, seeds };
  }

  // testable:isNewBattleForAutoExecution
  function isNewBattleForAutoExecution(baseline, runtime) {
    if (!baseline) return true;
    const seed = runtime?.context?.seed;
    if (seed != null && baseline.seed != null && Number(seed) !== Number(baseline.seed)) return true;
    return Number(runtime?.snapshot?.time ?? 0) < Number(baseline.time) - 1;
  }
  // end testable:isNewBattleForAutoExecution

  function findNewAutoExecutionBattle(auto) {
    for (const screen of pageDocument.querySelectorAll(".cat-battle-screen")) {
      const runtime = readBattleRuntime(screen);
      if (!runtime.context || runtime.snapshot?.result !== "playing") continue;
      if (runtime.context.seed != null && auto.baseline.seeds.has(runtime.context.seed)) continue;
      if (!isNewBattleForAutoExecution(auto.baseline.screens.get(screen), runtime)) continue;
      return runtime;
    }
    return null;
  }

  function pollAutoExecution() {
    if (!autoExecution) return;
    const current = autoExecution;
    try {
      if (performance.now() - current.armedAt > AUTO_EXECUTE_TIMEOUT_MS) {
        cancelAutoExecution("自动执行等待超时，已恢复脚本面板。", true);
        return;
      }
      const expiryError = onlineStrategyExpiryError(current.onlineStrategyId);
      if (expiryError) {
        cancelAutoExecution(`自动执行已取消：${expiryError}`, true);
        return;
      }
      const runtime = findNewAutoExecutionBattle(current);
      if (!runtime) {
        current.timer = setTimeout(pollAutoExecution, LOOP_MS);
        return;
      }
      const messages = validateStrategy(current.strategy, runtime);
      const errors = messages.filter((line) => line.startsWith("错误"));
      if (errors.length) {
        cancelAutoExecution(`自动执行已取消：\n${errors.join("\n")}`, true);
        return;
      }
      clearTimeout(current.timer);
      autoExecution = null;
      startExecutor(current.strategy, runtime);
    } catch (error) {
      cancelAutoExecution(`自动执行失败：${error instanceof Error ? error.message : String(error)}`, true);
      restoreWorkbench();
      syncStrategyControls();
    }
  }

  function cancelAutoExecution(message, updateStatus) {
    if (autoExecution?.timer) clearTimeout(autoExecution.timer);
    const wasArmed = Boolean(autoExecution);
    autoExecution = null;
    if (wasArmed) {
      restoreWorkbench();
      syncStrategyControls();
    }
    if (message && updateStatus) setRunStatus(message, true);
  }

  function scheduleExecutorTick() {
    if (!executor || executor.stopped) return;
    const now = performance.now();
    const delay = executor.nextActionAt > now ? executor.nextActionAt - now : LOOP_MS;
    executor.timer = setTimeout(executeTick, Math.max(0, delay));
  }

  function executeTick() {
    if (executor?.stopped) return;
    try {
      if (!executor.strategy) return;

      if (executor.waitingForBattle) {
        const started = findBattleRuntime(executor.expectedStageId, { requirePlaying: true });
        if (!started.context || !started.snapshot) {
          if (performance.now() - executor.waitStartedAt > BATTLE_START_TIMEOUT_MS) {
            stopExecutor("已点击开始战斗，但 20 秒内没有检测到战斗开始。若页面出现错误，请处理后重试。");
          } else {
            setRunStatus("已点击开始战斗，等待战斗快照…");
          }
          return;
        }
        const liveMessages = validateStrategy(executor.strategy, started);
        if (liveMessages.some((line) => line.startsWith("错误"))) {
          stopExecutor(`战斗已开始，但实时校验失败：\n${liveMessages.join("\n")}`);
          return;
        }
        executor.context = started.context;
        executor.waitingForBattle = false;
        executor.lastTime = started.snapshot.time;
        executor.staleSince = performance.now();
        executor.nextActionAt = 0;
        setRunStatus("战斗已开始，开始执行。");
      }

      const runtime = findBattleRuntime(executor.expectedStageId);
      if (!runtime.snapshot || !runtime.context) {
        stopExecutor("战斗快照消失，执行器已停止。");
        return;
      }
      const snapshot = runtime.snapshot;
      if (snapshot.result !== "playing") {
        stopExecutor(`战斗已结束（${snapshot.result}），执行器停止。`);
        return;
      }
      if (pageDocument.querySelector(".cat-battle-screen__overlay") || pageDocument.querySelector(".cat-battle-tip--modal")) {
        setRunStatus("运行中：战斗暂停或提示层尚未关闭。");
        return;
      }
      if (snapshot.time === executor.lastTime) {
        if (performance.now() - executor.staleSince > 1500) {
          setRunStatus("运行中：战斗时间没有推进；可能是游戏内暂停或浏览器限制了后台调度，用户脚本无法解除浏览器限制。");
        }
      } else {
        executor.lastTime = snapshot.time;
        executor.staleSince = performance.now();
      }
      if (performance.now() - executor.staleSince > 1500) return;
      applyPolicyPhases(executor, snapshot.time);
      const speedMode = parseSpeedChoice(ui.runSpeed.value);
      const speedState = manageExecutionSpeed(snapshot, runtime.context, speedMode);
      if (speedState?.busy) {
        executor.nextActionAt = performance.now() + ACTION_GAP_MS;
        updateRunningStatus(snapshot, speedState);
        return;
      }
      const requiredSpeed = speedMode === "auto" ? 1 : speedMode;
      if (speedState.current !== requiredSpeed) {
        updateRunningStatus(snapshot, speedState);
        return;
      }
      if (performance.now() < executor.nextActionAt) {
        updateRunningStatus(snapshot, speedState);
        return;
      }
      const acted = decideAndAct(snapshot, runtime.context);
      if (!executor || executor.stopped) return;
      if (acted) executor.nextActionAt = performance.now() + ACTION_GAP_MS;
      updateRunningStatus(snapshot, speedState);
    } catch (error) {
      stopExecutor(`执行器错误：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      scheduleExecutorTick();
    }
  }

  function decideAndAct(snapshot, context) {
    applyPolicyPhases(executor, snapshot.time);
    const policy = executor.policy;
    while (executor.actionIndex < policy.actions.length && policy.actions[executor.actionIndex].at <= snapshot.time) {
      const action = policy.actions[executor.actionIndex];
      if (action.type === "wait") {
        executor.actionIndex++;
        return true;
      }
      if (action.type === "deploy") {
        const outcome = tryDeploy(action.id, snapshot, context);
        if (outcome === "page") return true;
        if (outcome !== true) return scheduleMiss(snapshot, action);
        executor.actionIndex++;
        return true;
      }
      if (action.type === "wallet") {
        if (snapshot.walletLevel >= 8 || snapshot.money < snapshot.walletCost) {
          return scheduleMiss(snapshot, action);
        }
        if (!clickWallet()) return scheduleMiss(snapshot, action);
        executor.actionIndex++;
        return true;
      }
      if (snapshot.cannon < CANNON_READY || !clickCannon()) {
        return scheduleMiss(snapshot, action);
      }
      executor.actionIndex++;
      return true;
    }
    if (!policy.automatic) return false;

    if (snapshot.walletLevel < policy.walletTarget) {
      for (const id of policy.openers) {
        if (executor.opened.has(id)) continue;
        const outcome = tryDeploy(id, snapshot, context);
        if (outcome === "page") return true;
        if (outcome === true) {
          executor.opened.add(id);
          return true;
        }
      }
      if (snapshot.money >= snapshot.walletCost && clickWallet()) return true;
      if (policy.economyFirst) {
        return shouldFireCannon(snapshot, policy) ? clickCannon() : false;
      }
    }

    const counts = snapshot.onField ?? {};
    if (snapshot.walletLevel >= policy.walletTarget || !policy.economyFirst) {
      if (executor.sequenceIndex < policy.deploySequence.length) {
        const id = policy.deploySequence[executor.sequenceIndex];
        const outcome = tryDeploy(id, snapshot, context);
        if (outcome === "page") return true;
        if (outcome === true) {
          executor.sequenceIndex++;
          return true;
        }
        return shouldFireCannon(snapshot, policy) ? clickCannon() : false;
      }
    }
    for (const id of policy.priority) {
      if ((counts[id] ?? 0) < (policy.targetCounts[id] ?? 0)) {
        const outcome = tryDeploy(id, snapshot, context);
        if (outcome) return true;
      }
    }

    if (snapshot.time >= policy.fallbackAfter) {
      for (const id of policy.fallbackPriority) {
        const outcome = tryDeploy(id, snapshot, context);
        if (outcome) return true;
      }
    }
    return shouldFireCannon(snapshot, policy) ? clickCannon() : false;
  }

  // testable:shouldFireCannon
  function shouldFireCannon(snapshot, policy) {
    if (!policy.autoCannon || Number(snapshot.cannon ?? 0) < CANNON_READY) return false;
    if (Number(snapshot.time ?? 0) < policy.autoCannonAfter) return false;
    if (policy.autoCannonMinTargets <= 0) return true;
    const targetCount = cannonTargetCount(snapshot);
    if (targetCount != null) return targetCount >= policy.autoCannonMinTargets;
    return Number(snapshot.time ?? 0) >= policy.autoCannonFallbackAfter;
  }
  // end testable:shouldFireCannon

  // testable:cannonTargetCount
  function cannonTargetCount(snapshot) {
    if (Number.isFinite(snapshot?.cannonTargets)) return Math.max(0, Number(snapshot.cannonTargets));
    if (!Array.isArray(snapshot?.units)) return null;
    return snapshot.units.filter((unit) =>
      unit &&
      unit.side === "mouse" &&
      !unit.dead &&
      Number(unit.x) > 455
    ).length;
  }
  // end testable:cannonTargetCount

  // testable:battleUnitsFromReactValue
  function battleUnitsFromReactValue(value) {
    const units = Array.isArray(value?.units)
      ? value.units
      : Array.isArray(value?.current?.units)
        ? value.current.units
        : null;
    if (!units) return null;
    return units.some((unit) => unit?.side === "cat" || unit?.side === "mouse") ? units : null;
  }
  // end testable:battleUnitsFromReactValue

  function scheduleMiss(snapshot, action) {
    const policy = executor.policy;
    const late = snapshot.time - action.at;
    if (policy.strictTimeline && late > policy.timelineTolerance) {
      const label = action.id ? ` ${action.id}` : "";
      stopExecutor(`定时动作错过：${action.type}${label} @ ${action.at.toFixed(2)}s，当前 ${snapshot.time.toFixed(2)}s。`);
    } else if (!policy.strictTimeline && late > policy.timelineTolerance) {
      executor.actionIndex++;
    }
    return false;
  }

  // testable:tryDeploy
  function tryDeploy(id, snapshot, context) {
    const slot = context.team.findIndex((entry) => entry.id === id);
    if (slot < 0) throw new Error(`当前队伍没有 ${id}`);
    const entry = context.team[slot];
    if (snapshot.cats >= 20) return false;
    if ((snapshot.cooldowns?.[slot] ?? 0) > 0) return false;
    if (snapshot.money < entry.cost) return false;
    const last = executor.lastDeployAt?.[id], interval = executor.policy.deployIntervals?.[id] ?? 0;
    if (last != null && snapshot.time + 1e-9 < last + interval) return false;
    const outcome = pressDeployKey(slot, context);
    if (outcome === true) {
      executor.lastDeployAt ??= {};
      executor.lastDeployAt[id] = snapshot.time;
    }
    return outcome;
  }
  // end testable:tryDeploy

  function clickCardForId(id, context) {
    const slot = context.team.findIndex((entry) => entry.id === id);
    if (slot < 0) throw new Error(`当前队伍没有 ${id}`);
    return pressDeployKey(slot, context);
  }

  function deployKeyForSlot(slot) {
    return slot === 9 ? "0" : String(slot + 1);
  }

  function pressDeployKey(slot, context) {
    const pageButton = findPageButton();
    if (slot < 5) {
      const currentPage = pageButton ? readPage(pageButton) : 0;
      if (currentPage == null) return clickVisibleCard(slot, context);
      if (currentPage !== 0) {
        pageButton.click();
        return "page";
      }
    }
    // Keys 1-5 deploy the current page; 6-9 and 0 deploy absolute slots 5-9,
    // so back-page units never require switching pages.
    const key = deployKeyForSlot(slot);
    pageWindow.dispatchEvent(new pageWindow.KeyboardEvent("keydown", {
      key,
      code: `Digit${key}`,
      bubbles: true,
      cancelable: true,
    }));
    return true;
  }

  function clickVisibleCard(slot, context) {
    const button = [...pageDocument.querySelectorAll("button[title]")].find((candidate) => {
      const match = candidate.title.match(/\((\d+)\)\s*$/);
      return match && Number(match[1]) === slot + 1 && candidate.title.includes(context.team[slot].name);
    });
    if (!button) return false;
    button.click();
    return true;
  }

  function clickWallet() {
    const button = [...pageDocument.querySelectorAll("button[title]")].find((candidate) => {
      return /wallet/i.test(candidate.title) || candidate.title.includes("钱包") || candidate.title.includes("錢包");
    });
    if (!button) return false;
    button.click();
    return true;
  }

  function clickCannon() {
    const button = [...pageDocument.querySelectorAll("button[title]")].find((candidate) => {
      return /cannon/i.test(candidate.title) || candidate.title.includes("猫爪炮") || candidate.title.includes("貓爪炮");
    });
    if (!button) return false;
    button.click();
    return true;
  }

  function findPageButton() {
    return [...pageDocument.querySelectorAll("button")].find((button) => {
      if (!/switch.*cats|切换到另外|切換到另外/i.test(button.title || "")) return false;
      return /(?:^|\n)\s*\d+\s*\/\s*\d+\s*(?:\n|$)/.test(button.innerText || "");
    });
  }

  function readPage(button) {
    const match = (button?.innerText || "").match(/(\d+)\s*\/\s*(\d+)/);
    return match ? Number(match[1]) - 1 : null;
  }

  function findBattleSpeedButton() {
    return [...pageDocument.querySelectorAll("button")].find((candidate) => {
      const label = `${candidate.title || ""} ${candidate.getAttribute("aria-label") || ""}`;
      return /战斗速度|戰鬥速度|Battle speed/i.test(label);
    }) || null;
  }

  function readBattleSpeedNumber() {
    const button = findBattleSpeedButton();
    if (!button) return null;
    const label = `${button.innerText || ""} ${button.getAttribute("aria-label") || ""}`;
    const match = label.match(/([123])\s*(?:[×x]|倍)/i);
    return match ? Number(match[1]) : null;
  }

  function setStoredBattleSpeed(speed) {
    try {
      localStorage.setItem(BATTLE_SPEED_KEY, String(speed));
    } catch {
      // Storage is optional; the battle still starts at the previous speed.
    }
  }

  function cycleBattleSpeed() {
    const button = findBattleSpeedButton();
    if (!button || button.disabled) return false;
    button.click();
    return true;
  }

  function estimateIncome(snapshot, context) {
    const walletLevel = Math.max(1, Number(snapshot.walletLevel ?? 1));
    const hasFastCoins = (context?.items ?? []).some((item) => {
      return (typeof item === "string" ? item : item?.id) === "fast_coins";
    });
    const base = (25 + 8 * (walletLevel - 1)) * (hasFastCoins ? 1.3 : 1);
    const history = executor.moneyHistory;
    const sample = { time: snapshot.time, money: snapshot.money, walletLevel };
    const last = history.at(-1);
    if (!last || sample.time < last.time || sample.time - last.time > 1) history.length = 0;
    else if (sample.money < last.money || sample.walletLevel !== last.walletLevel) history.length = 0;
    history.push(sample);
    while (history.length > 2 && sample.time - history[0].time > 3) history.shift();
    if (history.length < 2) return { rate: base, base };
    const first = history[0];
    const seconds = sample.time - first.time;
    const observed = seconds > 0 ? (sample.money - first.money) / seconds : base;
    return { rate: Math.max(base, observed), base };
  }

  function earliestCandidate(candidates) {
    if (!candidates.length) return null;
    return candidates.reduce((best, candidate) => candidate.at < best.at ? candidate : best);
  }

  function estimateNextAction(snapshot, context, income) {
    const policy = executor.policy;
    const now = snapshot.time;
    const candidates = [];
    const add = (at, reason) => {
      if (!Number.isFinite(at)) return;
      candidates.push({ at: Math.max(now, at), reason });
    };

    for (let index = executor.actionIndex; index < policy.actions.length; index++) {
      const action = policy.actions[index];
      if (action.type === "wait") continue;
      add(action.at, `定时${action.type}`);
      break;
    }

    const nextPhase = (policy.phases ?? [])[executor.phaseIndex ?? 0];
    if (nextPhase) add(nextPhase.at, "策略阶段");

    if (!policy.automatic) return earliestCandidate(candidates);

    const money = Number(snapshot.money ?? 0);
    const maxMoney = Number(snapshot.maxMoney ?? (600 + 400 * (Number(snapshot.walletLevel ?? 1) - 1)));
    const team = context.team;
    const cooldowns = snapshot.cooldowns ?? [];
    const counts = snapshot.onField ?? {};

    const affordAt = (cost) => {
      const deficit = Math.max(0, Number(cost) - money);
      if (deficit <= 0) return now;
      if (money >= maxMoney) return Number.POSITIVE_INFINITY;
      return now + deficit / Math.max(1e-9, income.rate);
    };

    const deployAt = (id) => {
      const slot = team.findIndex((entry) => entry.id === id);
      if (slot < 0) return Number.POSITIVE_INFINITY;
      if (Number(snapshot.cats ?? 0) >= 20) return now;
      const entry = team[slot];
      const cooldown = Math.max(0, Number(cooldowns[slot] ?? 0)) * Math.max(0, Number(entry.cooldown ?? 0));
      const last = executor.lastDeployAt?.[id];
      const intervalAt = last == null ? now : last + (policy.deployIntervals?.[id] ?? 0);
      return Math.max(now + cooldown, affordAt(entry.cost ?? 0), intervalAt);
    };

    if (snapshot.walletLevel < policy.walletTarget) {
      add(affordAt(snapshot.walletCost), "钱包");
    }
    for (const id of policy.openers) {
      if (!executor.opened.has(id)) add(deployAt(id), `首发${id}`);
    }
    if (executor.sequenceIndex < policy.deploySequence.length) {
      add(deployAt(policy.deploySequence[executor.sequenceIndex]), "固定序列");
    }
    for (const id of policy.priority) {
      if ((counts[id] ?? 0) < (policy.targetCounts[id] ?? 0)) add(deployAt(id), `补位${id}`);
    }
    if (policy.fallbackPriority.length) {
      if (now >= policy.fallbackAfter) {
        for (const id of policy.fallbackPriority) add(deployAt(id), `兜底${id}`);
      } else {
        add(policy.fallbackAfter, "兜底时间");
      }
    }
    if (policy.autoCannon) {
      const cannon = Number(snapshot.cannon ?? 0);
      const readyAt = cannon >= CANNON_READY ? now : now + (CANNON_READY - cannon) * 30;
      const windowAt = Math.max(readyAt, policy.autoCannonAfter);
      const targets = cannonTargetCount(snapshot);
      if (now < windowAt) add(windowAt, "炮击窗口");
      else if (policy.autoCannonMinTargets > 0 && targets == null) add(policy.autoCannonFallbackAfter, "炮击兜底");
      else if (shouldFireCannon(snapshot, policy)) add(now, "炮击目标已出现");
    }
    return earliestCandidate(candidates);
  }

  function manageAutoSpeed(snapshot, context) {
    const current = readBattleSpeedNumber();
    if (current == null) {
      const missingSince = executor.autoSpeedMissingSince ||= performance.now();
      if (performance.now() - missingSince > AUTO_SPEED_STUCK_MS) {
        throw new Error("自动倍速找不到战斗倍速按钮；为避免在未知倍速下执行动作，执行器已停止。");
      }
      return { current: null, target: 1, eta: null, reason: "倍速未知", busy: false };
    }
    executor.autoSpeedMissingSince = 0;

    const income = estimateIncome(snapshot, context);
    const estimate = estimateNextAction(snapshot, context, income);
    const eta = estimate ? Math.max(0, estimate.at - snapshot.time) : Number.POSITIVE_INFINITY;
    const extraExit = Math.min(
      AUTO_SPEED_MAX_EXTRA_EXIT_SECONDS,
      Math.max(0, income.rate - income.base) * 1.5,
    );
    const exitSeconds = AUTO_SPEED_BASE_EXIT_SECONDS + extraExit;
    const enterSeconds = exitSeconds + AUTO_SPEED_ENTER_LEAD_SECONDS;
    const target = executor.autoSpeedTarget === 3
      ? (eta <= exitSeconds ? 1 : 3)
      : (eta >= enterSeconds ? 3 : 1);
    executor.autoSpeedTarget = target;
    executor.autoSpeedEta = eta;
    executor.autoSpeedReason = estimate?.reason ?? "无后续动作";

    if (current === target) {
      executor.autoSpeedStuckSince = 0;
      if (current > 1) executor.autoSpeedRaised = true;
      return { current, target, eta, exitSeconds, busy: false };
    }
    if (performance.now() < executor.nextActionAt) {
      return { current, target, eta, exitSeconds, busy: false, waiting: true };
    }
    const stuckSince = executor.autoSpeedStuckSince ||= performance.now();
    if (performance.now() - stuckSince > AUTO_SPEED_STUCK_MS) {
      throw new Error(`自动倍速无法从 ${current}× 切到 ${target}×；请手动切到 1× 后重试。`);
    }
    if (!cycleBattleSpeed()) {
      return { current, target, eta, exitSeconds, busy: false, disabled: true };
    }
    executor.autoSpeedRaised = true;
    return { current, target, eta, exitSeconds, busy: true };
  }

  // testable:parseSpeedChoice
  function parseSpeedChoice(value) {
    if (String(value) === "auto") return "auto";
    const target = Number(value);
    return target === 1 || target === 2 || target === 3 ? target : "auto";
  }
  // end testable:parseSpeedChoice

  function manageExecutionSpeed(snapshot, context, mode) {
    if (mode === "auto") return manageAutoSpeed(snapshot, context);
    return manageFixedSpeed(mode);
  }

  // testable:manageFixedSpeed
  function manageFixedSpeed(target) {
    const current = readBattleSpeedNumber();
    if (current == null) {
      const missingSince = executor.autoSpeedMissingSince ||= performance.now();
      if (performance.now() - missingSince > AUTO_SPEED_STUCK_MS) {
        throw new Error(`执行倍速找不到战斗倍速按钮（目标 ${target}×）；为避免在未知倍速下执行动作，执行器已停止。`);
      }
      return { current: null, target, eta: null, reason: "固定倍速", busy: false };
    }
    executor.autoSpeedMissingSince = 0;
    if (current === target) {
      executor.autoSpeedStuckSince = 0;
      return { current, target, eta: null, reason: "固定倍速", busy: false };
    }
    if (performance.now() < executor.nextActionAt) {
      return { current, target, eta: null, reason: "固定倍速", busy: false, waiting: true };
    }
    const stuckSince = executor.autoSpeedStuckSince ||= performance.now();
    if (performance.now() - stuckSince > AUTO_SPEED_STUCK_MS) {
      throw new Error(`执行倍速无法从 ${current}× 切到 ${target}×；请手动调整倍速后重试。`);
    }
    if (!cycleBattleSpeed()) {
      return { current, target, eta: null, reason: "固定倍速", busy: false, disabled: true };
    }
    executor.autoSpeedRaised = true;
    return { current, target, eta: null, reason: "固定倍速", busy: true };
  }
  // end testable:manageFixedSpeed

  function updateRunningStatus(snapshot, speedState = null) {
    const policy = executor.policy;
    const counts = policy.priority
      .map((id) => `${id}:${snapshot.onField?.[id] ?? 0}/${policy.targetCounts[id] ?? 0}`)
      .join(" ");
    const sequence = policy.deploySequence.length
      ? `  序列 ${executor.sequenceIndex}/${policy.deploySequence.length}`
      : "";
    const speed = speedState?.current ?? readBattleSpeedNumber();
    const speedMode = parseSpeedChoice(ui.runSpeed.value);
    const autoSpeed = speedMode === "auto";
    const speedText = speed == null ? "" : `  速度 ${speed}×${autoSpeed ? "（自动）" : `（目标 ${speedMode}×）`}`;
    let speedNote = "";
    if (autoSpeed) {
      const eta = executor.autoSpeedEta;
      const etaText = eta == null
        ? ""
        : Number.isFinite(eta)
          ? `，预计 ${eta.toFixed(1)}s 后可能有操作（${executor.autoSpeedReason || ""}）`
          : "，没有已知的后续操作";
      speedNote = `\n自动倍速：${executor.autoSpeedTarget === 3 ? "空闲 3×" : "动作前 1×"}${etaText}。`;
      if (speed != null && speed !== 1) speedNote += " 当前不会执行策略动作。";
    } else if (speed == null) {
      speedNote = `\n执行倍速：等待读取战斗倍速（目标 ${speedMode}×），确认前不会执行策略动作。`;
    } else if (speed !== speedMode) {
      speedNote = `\n执行倍速：目标 ${speedMode}×，当前 ${speed}×；切换完成后继续执行。`;
    } else if (speedMode !== 1) {
      speedNote = `\n执行倍速：固定 ${speedMode}×；动作节流按真实时间，游戏内时间轴会加速。`;
    }
    const cannonStatus = policy.autoCannon
      ? `炮击 ${shouldFireCannon(snapshot, policy) ? "目标就绪" : "待命"}`
      : "炮击关闭";
    const status = `运行中 t=${snapshot.time.toFixed(2)}s  钱包 ${snapshot.walletLevel}/${policy.walletTarget}${sequence}  金币 ${Math.floor(snapshot.money)}  场上 ${snapshot.cats}/20  ${cannonStatus}${speedText}\n${counts}${speedNote}`;
    if (status !== executor.lastStatus) {
      executor.lastStatus = status;
      setRunStatus(status);
    }
  }

  // testable:battleEngineFromReactValue
  function battleEngineFromReactValue(value) {
    const engine = value?.current ?? value;
    if (!engine || typeof engine !== "object") return null;
    if (!Number.isFinite(engine.tick)) return null;
    if (!Array.isArray(engine.actions)) return null;
    if (!engine.opts || typeof engine.opts !== "object") return null;
    if (typeof engine.snapshot !== "function") return null;
    return engine;
  }
  // end testable:battleEngineFromReactValue

  function findBattleRuntime(expectedStageId = null, { requirePlaying = false } = {}) {
    const screens = [...pageDocument.querySelectorAll(".cat-battle-screen")];
    for (const screen of screens) {
      const runtime = readBattleRuntime(screen);
      if (!runtime.context) continue;
      if (expectedStageId != null && Number(runtime.context.stageId) !== Number(expectedStageId)) continue;
      if (requirePlaying && runtime.snapshot?.result !== "playing") continue;
      return runtime;
    }
    return { context: null, snapshot: null, engine: null };
  }

  function readBattleRuntime(screen) {
    const fiberKey = Object.keys(screen).find((key) => key.startsWith("__reactFiber$"));
    if (!fiberKey) return { context: null, snapshot: null, engine: null };
    let context = null;
    let snapshot = null;
    let battleUnits = null;
    let engine = null;
    let fiber = screen[fiberKey];
    let depth = 0;
    while (fiber && depth++ < 40) {
      const props = fiber.memoizedProps;
      if (!context) {
        if (props && typeof props === "object" && "seed" in props && "stage" in props && Array.isArray(props.team)) {
          context = {
            stageId: Number(props.stage?.id),
            stageName: String(props.stage?.name ?? ""),
            seed: Number.isFinite(Number(props.seed)) ? Number(props.seed) : null,
            runId: String(props.runId ?? ""),
            team: props.team.map((entry, slot) => {
              const cat = entry?.cat ?? {};
              return {
                slot,
                id: String(cat.id ?? entry?.id ?? ""),
                name: String(cat.name ?? cat.id ?? entry?.id ?? ""),
                tier: String(cat.tier ?? ""),
                cost: Number(cat.cost ?? 0),
                cooldown: Number(cat.cooldown ?? 0),
                level: entry?.level == null ? null : Number(entry.level),
              };
            }).filter((entry) => entry.id),
            items: Array.isArray(props.items) ? props.items : [],
          };
        }
      }
      if (!snapshot || !battleUnits || !engine) {
        let hook = fiber.memoizedState;
        let hookIndex = 0;
        while (hook && hookIndex++ < 160) {
          const value = hook.memoizedState;
          battleUnits ??= battleUnitsFromReactValue(value);
          engine ??= battleEngineFromReactValue(value);
          if (isSnapshot(value)) {
            snapshot = value;
            if (battleUnits && engine) break;
          }
          hook = hook.next;
        }
      }
      if (context && snapshot && battleUnits && engine) break;
      fiber = fiber.return;
    }
    if (snapshot && !Number.isFinite(snapshot.cannonTargets)) {
      const targets = cannonTargetCount({ cannonTargets: snapshot.cannonTargets, units: battleUnits });
      if (targets != null) snapshot = { ...snapshot, cannonTargets: targets };
    }
    return { context, snapshot, engine };
  }

  function isSnapshot(value) {
    return value && typeof value === "object" &&
      Number.isFinite(value.time) &&
      Number.isFinite(value.money) &&
      Number.isFinite(value.walletLevel) &&
      Number.isFinite(value.walletCost) &&
      Number.isFinite(value.cats) &&
      value.onField && typeof value.onField === "object" &&
      Array.isArray(value.cooldowns) &&
      typeof value.result === "string";
  }
})();
