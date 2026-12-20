let currentDomain = "";

const store = globalThis.VEPStorage;
async function getRules() { return (await store.getState()).rules; }
async function setRules(rules) {
  const state = await store.getState();
  await store.replaceAll({ rules, pausedDomains: state.pausedDomains });
}
function say(text) { document.getElementById("msg").textContent = text; }

function groupKey(r) { return r.groupId || r.rule; }
function groupRules(rules) {
  const map = new Map();
  for (const r of rules) {
    const k = groupKey(r);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(r);
  }
  return [...map.values()];
}
function groupStatus(group, counts, paused) {
  // What this block is doing right now, for the badge + sorting.
  if (group.some(r => r.disabled)) return { kind: "off", label: "無効中", matches: 0 };
  if (paused) return { kind: "off", label: "一時停止中", matches: 0 };
  if (!counts) return { kind: "idle", label: "有効", matches: null };
  const matches = Math.max(...group.map(r => counts[r.selector] ?? 0));
  if (matches > 0) return { kind: "active", label: `●動作中 ${matches}件`, matches };
  return { kind: "idle", label: "このページに無し", matches: 0 };
}
function ruleRow(group, counts, paused) {
  const first = group[0];
  const disabled = group.some(r => r.disabled);
  const row = document.createElement("div");
  row.className = disabled ? "rule disabled" : "rule";
  const code = document.createElement("code");
  code.textContent = group.length > 1 ? `${first.rule}（他候補 ${group.length - 1}件）` : first.rule;
  const net = group.find(r => r.network?.host)?.network;
  if (net) code.textContent += ` 🌐通信ブロック: ${net.host}（${net.resourceType === "image" ? "画像" : "iframe"}）`;
  // Flag rules that match many elements on the current page — those are the
  // broad pre-v1.5 rules that hide neighbours. counts is null off-site.
  if (counts) {
    const worst = Math.max(...group.map(r => counts[r.selector] ?? 0));
    if (worst > 1) code.textContent += ` ⚠ ${worst}件にマッチ（広すぎるかも）`;
  }
  const toggleLabel = document.createElement("label");
  toggleLabel.className = "toggle";
  toggleLabel.title = "チェックを外すと、このブロックだけ無効化します（ルールは残ります）";
  const toggle = document.createElement("input");
  toggle.type = "checkbox";
  toggle.checked = !disabled;
  toggle.addEventListener("change", async () => {
    await store.mutate(() => store.setGroupDisabled(groupKey(first), !toggle.checked));
    say(toggle.checked ? `有効に戻しました: ${first.rule}` : `無効化しました: ${first.rule}`);
    render();
  });
  const toggleText = document.createElement("span");
  toggleText.textContent = "有効";
  toggleLabel.append(toggle, toggleText);
  const del = document.createElement("button");
  del.textContent = "取り消し";
  del.title = "このブロックを取り消す（要素が再表示されます）";
  del.addEventListener("click", async () => {
    await store.mutate(() => store.deleteGroup(groupKey(first)));
    say(`取り消しました: ${first.rule}`);
    render();
  });
  const status = groupStatus(group, counts, paused);
  const badge = document.createElement("span");
  badge.className = `status ${status.kind}`;
  badge.textContent = status.label;
  row.append(toggleLabel, badge, code, del);
  return row;
}

async function render() {
  const state = await store.getState();
  const rules = state.rules;
  const pauseBox = document.getElementById("pause-current");
  if (pauseBox) {
    pauseBox.checked = state.pausedDomains.includes(currentDomain);
    document.getElementById("pause-label").textContent = pauseBox.checked
      ? `このサイト（${currentDomain}）では一時停止中`
      : `このサイト（${currentDomain || "不明"}）では一時停止`;
  }
  const cur = document.getElementById("list-current");
  const allEl = document.getElementById("list-all");
  cur.innerHTML = ""; allEl.innerHTML = "";

  const paused = state.pausedDomains.includes(currentDomain);
  const mine = rules.filter(r => r.domain === currentDomain);
  let counts = null;
  if (mine.length) {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const res = await chrome.tabs.sendMessage(tab.id, {
        type: "VEP_COUNT",
        selectors: mine.map(r => r.selector),
      });
      counts = res?.counts || null;
    } catch (_) { /* content script not in this tab; counts stay unknown */ }
  }
  // Summary: totals + what is actually hiding something on this page.
  const groups = groupRules(rules);
  const disabledGroups = groups.filter(g => g.some(r => r.disabled)).length;
  const mineGroups = groupRules(mine);
  const activeGroups = mineGroups
    .map(g => groupStatus(g, counts, paused))
    .filter(s => s.kind === "active");
  const activeElements = activeGroups.reduce((n, s) => n + (s.matches || 0), 0);
  const summaryEl = document.getElementById("summary");
  if (summaryEl) {
    const activeText = paused
      ? "このサイトは一時停止中（動作中のブロックなし）"
      : counts
        ? `今このページで<b>動作中 ${activeGroups.length}件</b>（${activeElements}要素を非表示中）`
        : "動作状況は不明（ページを再読み込みすると確認できます）";
    summaryEl.innerHTML =
      `ブロックリスト全${groups.length}件（有効${groups.length - disabledGroups}・無効${disabledGroups}）` +
      `<br>このサイト ${mineGroups.length}件 ／ ${activeText}`;
  }
  if (!mine.length) cur.innerHTML = `<div class="empty">このサイト (${currentDomain || "不明"}) のルールはまだありません。</div>`;
  else {
    const rank = { active: 0, idle: 1, off: 2 };
    mineGroups
      .map(g => [groupStatus(g, counts, paused), g])
      .sort((a, b) => rank[a[0].kind] - rank[b[0].kind])
      .forEach(([, g]) => cur.appendChild(ruleRow(g, counts, paused)));
  }

  if (!rules.length) {
    allEl.innerHTML = `<div class="empty">ブロック中の要素はまだありません。</div>`;
    return;
  }
  const byDomain = new Map();
  for (const r of rules) {
    if (!byDomain.has(r.domain)) byDomain.set(r.domain, []);
    byDomain.get(r.domain).push(r);
  }
  for (const [domain, list] of byDomain) {
    const h = document.createElement("div");
    h.className = "domain";
    h.textContent = domain;
    allEl.appendChild(h);
    groupRules(list).forEach(g => allEl.appendChild(ruleRow(g)));
  }
}

async function startPickerOn(tabId) {
  // Verify the content script actually acknowledged, and that it is the
  // current version. An old script left in an open tab after an extension
  // update used to swallow VEP_START silently (popup closed, no picker).
  const expected = chrome.runtime.getManifest?.().version;
  const tryStart = async () => {
    const res = await chrome.tabs.sendMessage(tabId, { type: "VEP_START" });
    if (!res?.ok) throw new Error("コンテンツスクリプトから応答がありません");
    if (expected && res.version && res.version !== expected) {
      throw new Error(`古い版（${res.version}）がタブに残っています。ページを再読み込みしてください`);
    }
    return true;
  };
  try {
    return await tryStart();
  } catch (firstError) {
    if (String(firstError?.message || "").includes("再読み込み")) throw firstError;
    if (!chrome.scripting?.executeScript) {
      throw new Error(`注入APIが使えません（${firstError?.message || firstError}）`);
    }
    await chrome.scripting.insertCSS({ target: { tabId }, files: ["picker.css"] });
    await chrome.scripting.executeScript({ target: { tabId }, files: ["storage.js", "content.js"] });
    return tryStart();
  }
}

document.getElementById("start").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  try {
    await startPickerOn(tab.id);
    window.close();
  } catch (e) {
    say(`起動できませんでした: ${e?.message || e}（vivaldi://等の内部ページでは動作しません）`);
  }
});

document.getElementById("undo").addEventListener("click", async () => {
  const all = await getRules();
  if (!all.length) { say("取り消せるブロックがありません。"); return; }
  const newest = [...all].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0];
  const lastKey = groupKey(newest);
  const removed = all.filter(r => groupKey(r) === lastKey);
  await store.mutate(() => store.deleteGroup(lastKey));
  say(`取り消しました: ${removed[0].rule}（候補 ${removed.length}件）`);
  render();
});

// Remove old rules pinned to a single generated-looking id/class token.
// Those can never match again after the site regenerates its names.
function looksGeneratedRule(r) {
  const sel = (r.selector || "").trim();
  const m = sel.match(/^[#.]([A-Za-z0-9_-]+)$/);
  if (!m) return false;
  const t = m[1];
  if (/^\d/.test(t)) return true;
  const digitRatio = ((t.match(/\d/g) || []).length) / t.length;
  if (digitRatio > 0.25) return true;
  const letters = t.replace(/[^a-z]/gi, "");
  const vowels = (letters.match(/[aeiou]/gi) || []).length;
  const vowelRatio = letters.length ? vowels / letters.length : 0;
  if (t.length <= 7 && vowelRatio < 0.25) return true;
  if (t.length <= 5 && !/[-_]/.test(t)) return true;
  return false;
}
document.getElementById("cleanup").addEventListener("click", async () => {
  const all = await getRules();
  const kept = all.filter(r => !looksGeneratedRule(r));
  await setRules(kept);
  say(`ランダム名っぽいルールを ${all.length - kept.length}件削除しました。`);
  render();
});

function download(filename, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
document.getElementById("export").addEventListener("click", async () => {
  const all = await getRules();
  const rules = all.filter(r => !r.disabled);
  const text = rules.map(r => r.rule).join("\n") + (rules.length ? "\n" : "");
  download("vivaldi-element-rules.txt", text, "text/plain");
  const netCount = rules.filter(r => r.network?.host).length;
  const disabledCount = all.length - rules.length;
  say(`${rules.length}件を書き出しました。Vivaldi本体のカスタムリストにも取り込めます。`
    + (netCount ? `（通信ブロック${netCount}件分は含まれません）` : "")
    + (disabledCount ? `（無効中の${disabledCount}件は含まれません）` : ""));
});

document.getElementById("copy").addEventListener("click", async () => {
  const all = await getRules();
  const rules = all.filter(r => !r.disabled);
  await navigator.clipboard.writeText(rules.map(r => r.rule).join("\n"));
  say(`${rules.length}件をコピーしました。`
    + (all.length > rules.length ? `（無効中の${all.length - rules.length}件は含まれません）` : ""));
});

document.getElementById("clear-current").addEventListener("click", async () => {
  const all = await getRules();
  await setRules(all.filter(r => r.domain !== currentDomain));
  render();
  say("このサイト分のルールを削除しました。");
});

document.getElementById("pause-current")?.addEventListener("change", async (e) => {
  if (!currentDomain) return;
  await store.mutate(() => store.setPaused(currentDomain, e.target.checked));
  say(e.target.checked
    ? `このサイトでは一時停止しました（ルールは残っています）。`
    : `このサイトで再開しました。`);
  render();
});

// ---------- backup export / import (v0.11) ----------
// JSON backup carries everything .txt cannot: disabled flags, network
// blocking designations, groupings, and paused sites — so overwriting
// the extension folder or moving devices does not lose rules. Import
// also accepts the plain .txt rule list (domain##selector lines).
async function backupObject() {
  const state = await store.getState();
  return {
    format: "vivaldi-element-picker-backup",
    version: 1,
    appVersion: chrome.runtime.getManifest?.().version || "",
    exportedAt: new Date().toISOString(),
    rules: state.rules,
    pausedDomains: state.pausedDomains,
  };
}
document.getElementById("export-json").addEventListener("click", async () => {
  const backup = await backupObject();
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
  download(`vivaldi-element-picker-backup-${stamp}.json`,
    JSON.stringify(backup, null, 2), "application/json");
  say(`バックアップを書き出しました（ルール${backup.rules.length}件）。`);
});
document.getElementById("copy-json").addEventListener("click", async () => {
  const backup = await backupObject();
  await navigator.clipboard.writeText(JSON.stringify(backup, null, 2));
  say(`バックアップをコピーしました（ルール${backup.rules.length}件）。`);
});

function isHostname(h) {
  return typeof h === "string" && h.length <= 253
    && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i.test(h);
}
function isSafeImportSelector(sel) {
  if (typeof sel !== "string" || !sel || sel.length > 2000) return false;
  if (/[{};\n\r]/.test(sel) || /url\s*\(|@import/i.test(sel)) return false;
  if (/^(\*|html|body)(\s|,|$)/i.test(sel.trim())) return false;
  try { return CSS.supports(`selector(${sel})`); } catch (_) { return false; }
}
function sanitizeImportedRule(raw) {
  if (!raw || typeof raw !== "object") return null;
  const domain = String(raw.domain || "").trim().toLowerCase();
  const selector = String(raw.selector || "").trim();
  if (!isHostname(domain) || !isSafeImportSelector(selector)) return null;
  const rule = { domain, selector, rule: `${domain}##${selector}`,
    groupId: /^[A-Za-z0-9:_-]{1,80}$/.test(raw.groupId || "")
      ? raw.groupId : "gimp" + Math.random().toString(36).slice(2, 10),
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now() };
  if (raw.disabled) rule.disabled = true;
  const host = String(raw.network?.host || "").trim().toLowerCase();
  if (isHostname(host)) {
    rule.network = { host,
      resourceType: raw.network.resourceType === "image" ? "image" : "sub_frame" };
  }
  return rule;
}
function parseImport(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) throw new Error("取り込む内容が空です");
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const data = JSON.parse(trimmed);
    const rawRules = Array.isArray(data) ? data : data.rules;
    if (!Array.isArray(rawRules)) throw new Error("JSONにルール一覧（rules）がありません");
    const rules = [];
    let invalid = 0;
    for (const raw of rawRules) {
      const r = sanitizeImportedRule(raw);
      if (r) rules.push(r); else invalid++;
    }
    const pausedDomains = (Array.isArray(data.pausedDomains) ? data.pausedDomains : [])
      .map(d => String(d).trim().toLowerCase()).filter(isHostname);
    return { rules, pausedDomains, invalid, source: "JSONバックアップ" };
  }
  // Plain .txt rule list: domain##selector per line (comma domains ok).
  const rules = [];
  let invalid = 0;
  for (const line of trimmed.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("!") || t.startsWith("[")) continue;
    const m = t.match(/^([^#\s]+)##(.+)$/);
    if (!m) { invalid++; continue; }
    const selector = m[2].trim();
    let ok = false;
    for (const domain of m[1].split(",").map(d => d.trim().toLowerCase())) {
      const r = sanitizeImportedRule({ domain, selector });
      if (r) { rules.push(r); ok = true; }
    }
    if (!ok) invalid++;
  }
  return { rules, pausedDomains: [], invalid, source: ".txtルール" };
}

let pendingImport = null;
let replaceArmed = false;
function showImportPanel(parsed) {
  pendingImport = parsed;
  replaceArmed = false;
  const replaceBtn = document.getElementById("import-replace");
  replaceBtn.textContent = "置き換えて取り込む（今のルールを消す）";
  const groups = new Set(parsed.rules.map(r => r.groupId)).size;
  const disabled = parsed.rules.filter(r => r.disabled).length;
  const net = parsed.rules.filter(r => r.network).length;
  document.getElementById("import-summary").textContent =
    `${parsed.source}を読み込みました: ルール${parsed.rules.length}件（${groups}グループ）`
    + (disabled ? `、無効中${disabled}件` : "")
    + (net ? `、通信ブロック${net}件` : "")
    + (parsed.pausedDomains.length ? `、一時停止サイト${parsed.pausedDomains.length}件` : "")
    + (parsed.invalid ? `。読み込めなかった行${parsed.invalid}件は除外します` : "")
    + "。取り込み方を選んでください。";
  document.getElementById("import-panel").style.display = "block";
}
function hideImportPanel() {
  pendingImport = null;
  replaceArmed = false;
  document.getElementById("import-panel").style.display = "none";
}
async function applyImport(mode) {
  if (!pendingImport) return;
  const parsed = pendingImport;
  const state = await store.getState();
  let rules, pausedDomains, added = 0, skipped = 0;
  if (mode === "replace") {
    const seen = new Set();
    rules = parsed.rules.filter(r => !seen.has(r.rule) && seen.add(r.rule));
    added = rules.length;
    skipped = parsed.rules.length - added;
    pausedDomains = parsed.pausedDomains;
  } else {
    const existingRules = new Set(state.rules.map(r => r.rule));
    const existingGroups = new Set(state.rules.map(r => groupKey(r)));
    const remap = new Map();
    const fresh = [];
    for (const r of parsed.rules) {
      if (existingRules.has(r.rule)) { skipped++; continue; }
      existingRules.add(r.rule);
      let gid = r.groupId;
      if (existingGroups.has(gid)) {
        // Same group id as a different existing group: keep the imported
        // group together under a fresh id instead of merging into it.
        if (!remap.has(gid)) remap.set(gid, "gimp" + Math.random().toString(36).slice(2, 10));
        gid = remap.get(gid);
      }
      fresh.push({ ...r, groupId: gid });
    }
    added = fresh.length;
    rules = [...state.rules, ...fresh];
    pausedDomains = [...new Set([...state.pausedDomains, ...parsed.pausedDomains])];
  }
  await store.mutate(() => store.replaceAll({ rules, pausedDomains }));
  hideImportPanel();
  say(mode === "replace"
    ? `置き換えて取り込みました（${added}件${skipped ? `、重複${skipped}件除外` : ""}）。`
    : `追加で取り込みました（新規${added}件${skipped ? `、既存と重複${skipped}件はそのまま` : ""}）。`);
  render();
}
document.getElementById("import-merge").addEventListener("click", () => applyImport("merge"));
document.getElementById("import-replace").addEventListener("click", (e) => {
  if (!replaceArmed) {
    replaceArmed = true;
    e.target.textContent = "本当に置き換えますか？ もう一度押すと実行します";
    return;
  }
  applyImport("replace");
});
document.getElementById("import-cancel").addEventListener("click", () => {
  hideImportPanel();
  say("取り込みをキャンセルしました。");
});
function offerImport(text) {
  try {
    const parsed = parseImport(text);
    if (!parsed.rules.length) { say("取り込めるルールが見つかりませんでした。"); return; }
    showImportPanel(parsed);
  } catch (e) {
    say(`読み込めませんでした: ${e?.message || e}`);
  }
}
document.getElementById("import-paste").addEventListener("click", () => {
  offerImport(document.getElementById("import-text").value);
});
const importFileInput = document.getElementById("import-file");
document.getElementById("import-file-btn").addEventListener("click", () => importFileInput.click());
importFileInput.addEventListener("change", async () => {
  const file = importFileInput.files?.[0];
  importFileInput.value = "";
  if (!file) return;
  try { offerImport(await file.text()); }
  catch (e) { say(`ファイルを読めませんでした: ${e?.message || e}`); }
});

(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try { currentDomain = new URL(tab.url).hostname; } catch (_) { currentDomain = ""; }
  render();
})();

// Self-update runs in its own tab: the folder-permission dialog would
// close the popup and kill the update flow mid-way.
document.getElementById("self-update")?.addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("updater.html") });
  window.close();
});
