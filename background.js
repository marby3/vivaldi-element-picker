try { importScripts("storage.js"); } catch (_) {}
// ---------- network blocking (declarativeNetRequest) ----------
// Rules may carry an opt-in `network: {host, resourceType}`. Each such rule
// becomes a DNR dynamic rule scoped to that one site as initiator, the
// source host including subdomains (requestDomains), and the one resource
// type — so other sites using the same host are unaffected. Dynamic rules
// are per-profile and not synced; they are rebuilt here from the synced
// rule list on install, browser start, and every rule change. Where DNR is
// unavailable (possibly Android), hiding still works on its own.
// Same registrable-domain reduction as content.js, applied again here so
// rules saved by v1.7.0 (full hostname, e.g. ads1.example.net) also block
// the whole source domain including sibling subdomains.
const MULTI_SUFFIXES = new Set([
  "co.jp", "ne.jp", "or.jp", "ac.jp", "go.jp", "ad.jp", "ed.jp", "gr.jp", "lg.jp",
  "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "net.uk",
  "com.au", "net.au", "org.au", "edu.au", "gov.au",
  "co.nz", "org.nz", "net.nz", "ac.nz", "govt.nz",
  "co.kr", "or.kr", "ne.kr", "ac.kr", "go.kr",
  "com.tw", "org.tw", "net.tw", "edu.tw", "gov.tw",
  "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn", "ac.cn",
  "com.hk", "org.hk", "net.hk", "edu.hk", "gov.hk",
  "com.sg", "org.sg", "net.sg", "edu.sg", "gov.sg",
  "co.in", "com.in", "net.in", "org.in", "ac.in", "gov.in",
  "com.br", "net.br", "org.br", "gov.br", "edu.br",
  "github.io", "gitlab.io", "netlify.app", "vercel.app", "herokuapp.com",
  "appspot.com", "blogspot.com", "wordpress.com", "cloudfront.net",
  "s3.amazonaws.com", "storage.googleapis.com",
]);
function registrableDomain(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/\.$/, "");
  const labels = host.split(".").filter(Boolean);
  if (labels.length <= 2 || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return host;
  const lastTwo = labels.slice(-2).join(".");
  const lastThree = labels.slice(-3).join(".");
  if (MULTI_SUFFIXES.has(lastThree)) return labels.slice(-4).join(".");
  if (MULTI_SUFFIXES.has(lastTwo)) return labels.slice(-3).join(".");
  return lastTwo;
}
let rebuildQueue = Promise.resolve();
function rebuildNetworkRules() {
  // Serialize rebuilds so a stale read cannot overwrite a newer one.
  rebuildQueue = rebuildQueue.then(doRebuild, doRebuild);
  return rebuildQueue;
}
async function doRebuild() {
  if (!chrome.declarativeNetRequest?.updateDynamicRules) return;
  const state = await globalThis.VEPStorage.getState();
  const paused = new Set(state.pausedDomains);
  const rules = state.rules.filter(r => !paused.has(r.domain) && !r.disabled);
  const seen = new Set();
  const addRules = [];
  for (const r of rules) {
    if (!r.network?.host || !r.domain) continue;
    const resourceType = r.network.resourceType === "image" ? "image" : "sub_frame";
    const host = registrableDomain(r.network.host);
    if (!host || host === registrableDomain(r.domain)) continue;
    const key = `${r.domain}|${host}|${resourceType}`;
    if (seen.has(key)) continue;
    seen.add(key);
    addRules.push({
      id: addRules.length + 1,
      priority: 1,
      action: { type: "block" },
      condition: {
        requestDomains: [host],
        initiatorDomains: [r.domain],
        resourceTypes: [resourceType],
      },
    });
  }
  try {
    const existing = await chrome.declarativeNetRequest.getDynamicRules();
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: existing.map(r => r.id),
      addRules,
    });
  } catch (_) {}
}
chrome.runtime.onInstalled.addListener(rebuildNetworkRules);
if (chrome.runtime.onStartup) chrome.runtime.onStartup.addListener(rebuildNetworkRules);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" && area !== "sync") return;
  if (Object.keys(changes).some(k => k.startsWith("g:") || k === "rules" || k === "pausedDomains")) {
    rebuildNetworkRules();
  }
});
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "VEP_NET_SUPPORTED") {
    sendResponse({ supported: !!chrome.declarativeNetRequest?.updateDynamicRules });
  }
});

// Right-click menu is desktop-only. Android Vivaldi may not provide
// chrome.contextMenus, so guard it — the popup is the entry point there.
chrome.runtime.onInstalled.addListener(() => {
  if (!chrome.contextMenus) return;
  try {
    chrome.contextMenus.create({
      id: "vep-start",
      title: "要素をブロック（ピッカー起動）",
      contexts: ["page", "selection", "image", "link"]
    });
  } catch (_) {}
});
async function startPickerOn(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: "VEP_START" });
    return true;
  } catch (_) {
    try {
      await chrome.scripting.insertCSS({ target: { tabId }, files: ["picker.css"] });
      await chrome.scripting.executeScript({ target: { tabId }, files: ["storage.js", "content.js"] });
      await chrome.tabs.sendMessage(tabId, { type: "VEP_START" });
      return true;
    } catch (_) { return false; }
  }
}
if (chrome.contextMenus) {
  chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    if (info.menuItemId !== "vep-start" || !tab?.id) return;
    await startPickerOn(tab.id);
  });
}
if (chrome.commands?.onCommand) {
  chrome.commands.onCommand.addListener(async (command) => {
    if (command !== "vep-start") return;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) await startPickerOn(tab.id);
  });
}
