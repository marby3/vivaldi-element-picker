(() => {
  const VEP_VERSION = "0.12.3";
  if (window.__vepLoadedVersion === VEP_VERSION) return;
  window.__vepLoadedVersion = VEP_VERSION;
  window.__vepLoaded = true;

  const DOMAIN = location.hostname;
  let picking = false;
  let hovered = null;
  let selected = null;
  let bar = null;
  let uiHost = null;
  let overlay = null;
  let currentSelector = "";
  let currentCandidates = [];
  let currentNetwork = null;
  let navHistory = [];
  let toastTimer = null;
  let netSupported = null; // null=unknown, asked of background once
  // Pick mode: "instant" = tap blocks immediately, long-press previews.
  // "select" = tap only previews (manual save button). Long-press does not
  // register on some Android Vivaldi setups, so select mode removes the
  // dependence on press duration entirely. Persisted per device.
  let pickMode = "instant";
  try {
    const applyMode = d => {
      if (d?.vepPickMode === "select") { pickMode = "select"; updateModeButton(); }
    };
    const maybePromise = chrome.storage.local.get({ vepPickMode: "instant" }, applyMode);
    maybePromise?.then?.(applyMode)?.catch?.(() => {});
  } catch (_) {}
  function updateModeButton() {
    const btn = bar?.querySelector("#vep-mode");
    if (!btn) return;
    btn.textContent = pickMode === "select"
      ? "モード: 選択のみ（タップでプレビュー）"
      : "モード: 即ブロック（タップで即消し／長押しで調整）";
  }
  function togglePickMode() {
    pickMode = pickMode === "select" ? "instant" : "select";
    updateModeButton();
    try { chrome.storage.local.set({ vepPickMode: pickMode })?.catch?.(() => {}); } catch (_) {}
  }
  function setStatus(text) {
    const el = bar?.querySelector("#vep-status");
    if (!el) return;
    el.textContent = text || "";
    el.style.display = text ? "block" : "none";
  }

  // Rule storage lives in storage.js (shared with popup/background):
  // one group per sync key, sync authoritative, local-only fallback flag.
  const store = globalThis.VEPStorage;

  // ---------- applying rules ----------
  // The script runs at document_start, but chrome.storage is async, so rules
  // read from it can only land after the page has started rendering — the
  // element flashes visible, then hides. To hide before first paint, the
  // selectors for this domain are mirrored into the page's localStorage
  // (readable synchronously) and injected immediately on the next visit;
  // the async storage read then refreshes both the style and the mirror.
  // Trade-offs: the mirror is visible to the site itself (selectors only),
  // and a rule deleted while the page was closed hides once more on the
  // next visit until the async refresh corrects it (a fraction of a second).
  const STYLE_ID = "vep-apply-style";
  const CACHE_KEY = "__vep_rules_cache_v1";
  function injectSelectors(selectors) {
    let el = document.getElementById(STYLE_ID);
    if (!selectors.length) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement("style");
      el.id = STYLE_ID;
      (document.head || document.documentElement).appendChild(el);
    }
    el.textContent = selectors.map(s => `${cssEscapeSelector(s)} { display: none !important; }`).join("\n");
  }
  // The mirror lives in page localStorage, so the site can rewrite it.
  // Only inject selectors that cannot break out of the rule or nuke the page.
  function isSafeCachedSelector(sel) {
    if (typeof sel !== "string" || !sel || sel.length > 2000) return false;
    if (/[{};\n\r]/.test(sel) || /url\s*\(|@import/i.test(sel)) return false;
    if (/^(\*|html|body)(\s|,|$)/i.test(sel.trim())) return false;
    try { return CSS.supports(`selector(${sel})`); } catch (_) { return false; }
  }
  function readCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return Array.isArray(parsed) ? parsed.filter(isSafeCachedSelector) : [];
    } catch (_) { return []; }
  }
  function writeCache(selectors) {
    try {
      if (selectors.length) localStorage.setItem(CACHE_KEY, JSON.stringify(selectors));
      else localStorage.removeItem(CACHE_KEY);
    } catch (_) {}
  }
  // Synchronous, before the body is parsed (document_start).
  injectSelectors(readCache());
  async function applyRules() {
    const state = await store.getState();
    const paused = state.pausedDomains.includes(DOMAIN);
    const selectors = paused ? [] : state.rules
      .filter(r => r.domain === DOMAIN && !r.disabled).map(r => r.selector);
    injectSelectors(selectors);
    writeCache(selectors);
  }
  // Selectors we generate are already valid CSS; this is only a safety pass-through.
  function cssEscapeSelector(s) { return s; }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" && area !== "sync") return;
    if (Object.keys(changes).some(k => k.startsWith("g:") || k === "rules" || k === "pausedDomains")) {
      applyRules();
    }
  });

  // ---------- selector generation ----------
  // Many ad networks regenerate id/class names on every page load
  // (e.g. "##x6f1cu", "##qawmn"). A rule pinned to such a token can never
  // match again. So: (1) tokens that look generated are never used, and
  // (2) each pick saves several candidate selectors (structural path,
  // stable attributes, stable id/class) as one group — if any candidate
  // still matches on the next load, the element stays hidden.
  function isStableToken(t) {
    if (!t || t.length < 3) return false;
    if (/^\d/.test(t)) return false;
    const digitRatio = ((t.match(/\d/g) || []).length) / t.length;
    if (digitRatio > 0.25) return false;
    if (/[-_]/.test(t)) return t.length >= 5;
    const letters = t.replace(/[^a-z]/gi, "");
    const vowels = (letters.match(/[aeiou]/gi) || []).length;
    const vowelRatio = letters.length ? vowels / letters.length : 0;
    if (t.length <= 7 && vowelRatio < 0.25) return false; // consonant-heavy gibberish
    if (t.length <= 5) return false; // too short to trust (asm, plawa, ...)
    return true;
  }
  function stableClasses(el) {
    // Never let picker UI classes (vep-highlight) into a saved selector:
    // they pass the stability check but never exist on the next visit.
    return [...(el.classList || [])]
      .filter(c => !c.startsWith("vep-") && isStableToken(c));
  }
  function structuralSelector(el) {
    // Always anchor the path at <body> or a stable-id ancestor. A truncated
    // relative path (the old 6-level cap) matches every similar subtree on
    // the page, which hid neighbouring elements the user never picked.
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      if (node !== el && node.id && isStableToken(node.id)) {
        parts.unshift("#" + CSS.escape(node.id));
        break;
      }
      let part = node.tagName.toLowerCase();
      const parent = node.parentElement;
      if (parent) {
        // :nth-of-type counts only siblings with the SAME tag, so the index
        // must be taken within that filtered list, not within all children.
        const sameTag = [...parent.children].filter(c => c.tagName === node.tagName);
        if (sameTag.length > 1) part += `:nth-of-type(${sameTag.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      if (node === document.body) break;
      node = parent;
    }
    return parts.join(" > ");
  }
  // How many elements a selector matches right now, and whether the picked
  // element is one of them. -1 = selector did not parse.
  function matchInfo(el, sel) {
    try {
      const found = document.querySelectorAll(sel);
      return { count: found.length, includes: [...found].includes(el) };
    } catch (_) {
      return { count: -1, includes: false };
    }
  }
  function attributeCandidate(el) {
    const own = el.getAttribute && (el.getAttribute("src") || el.getAttribute("href"));
    const inner = el.querySelector && el.querySelector("iframe[src], img[src], a[href]");
    const targets = [];
    if (own) targets.push({ tag: el.tagName.toLowerCase(), attr: el.hasAttribute("src") ? "src" : "href", value: own, self: true });
    if (inner) {
      const attr = inner.hasAttribute("src") ? "src" : "href";
      targets.push({ tag: inner.tagName.toLowerCase(), attr, value: inner.getAttribute(attr), self: false });
    }
    for (const t of targets) {
      try {
        const u = new URL(t.value, location.href);
        if (u.hostname && u.hostname !== location.hostname) {
          return t.self
            ? `${t.tag}[${t.attr}*="${u.hostname}"]`
            : `${el.tagName.toLowerCase()}:has(${t.tag}[${t.attr}*="${u.hostname}"])`;
        }
      } catch (_) {}
    }
    return null;
  }
  function rawCandidates(el) {
    const out = [];
    const push = (s) => { if (s && !out.includes(s)) out.push(s); };
    push(structuralSelector(el));
    push(attributeCandidate(el));
    if (el.id && isStableToken(el.id)) push("#" + CSS.escape(el.id));
    const sc = stableClasses(el);
    if (sc.length) {
      const classSel = el.tagName.toLowerCase() + sc.map(c => "." + CSS.escape(c)).join("");
      push(classSel);
      // Scoped variant: anchored parent path + class. Often unique where the
      // bare class is shared by many siblings, and survives sibling reordering
      // better than the full structural path.
      if (el.parentElement && el.parentElement !== document.body) {
        push(structuralSelector(el.parentElement) + " > " + classSel);
      }
    }
    return out;
  }
  // Every saved candidate is applied (OR), so the broadest one wins. A
  // candidate is therefore only kept if it matches the picked element and
  // nothing else right now — generic classes (div.card) and :has() host
  // selectors routinely match dozens of neighbours and are dropped here.
  function candidateReport(el) {
    const kept = [];
    const dropped = [];
    for (const sel of rawCandidates(el)) {
      const { count, includes } = matchInfo(el, sel);
      if (count === 1 && includes) kept.push(sel);
      else dropped.push({ selector: sel, count });
    }
    // No unverified fallback: if nothing matches exactly this element
    // (duplicate ids, shadow DOM, detached node), saving is refused and
    // the bar says why, instead of storing a broad or dead selector.
    return { kept: kept.slice(0, 3), dropped };
  }
  function candidateSelectors(el) { return candidateReport(el).kept; }
  function uniqueSelector(el) { return candidateSelectors(el)[0] || el.tagName.toLowerCase(); }

  // Broaden / narrow: walk up or down one level
  function parentSelector(selEl) { return selEl?.parentElement || null; }

  // ---------- optional network blocking ----------
  // Hiding is cosmetic; the iframe/img still loads. When the picked element
  // (or a descendant) loads from another domain, the user may opt in to also
  // blocking that traffic — scoped to THIS site as initiator, the source
  // host including its subdomains, and the one resource type. Never
  // automatic: a shared host (video embeds, common CDNs) would take other
  // embeds on the same site down with it, so the bar shows how many
  // elements on the page load from that host before the user decides.
  const SHARED_HOSTS = [
    "youtube.com", "youtube-nocookie.com", "google.com", "gstatic.com",
    "googleapis.com", "twitter.com", "x.com", "facebook.com", "instagram.com",
    "cloudflare.com", "akamaized.net", "cloudfront.net", "amazonaws.com",
  ];
  // Registrable domain (eTLD+1), so ads1.example.net and ads2.example.net
  // are one source. No Public Suffix List is available to extensions, so
  // common multi-label suffixes (co.jp, github.io, ...) are listed; for an
  // unlisted multi-label suffix this can over-broaden by one label, which
  // is why the bar always shows the exact domain that will be blocked and
  // the checkbox stays opt-in.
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
  function networkCandidate(el) {
    const nodes = [];
    if (el.matches?.("iframe[src], img[src]")) nodes.push(el);
    el.querySelectorAll?.("iframe[src], img[src]").forEach(n => nodes.push(n));
    for (const n of nodes) {
      let u;
      try { u = new URL(n.getAttribute("src"), location.href); } catch (_) { continue; }
      if (!u.hostname || u.hostname === DOMAIN) continue;
      if (u.protocol !== "http:" && u.protocol !== "https:") continue;
      const host = registrableDomain(u.hostname);
      // Same registrable domain as the page itself: blocking would hit
      // first-party subdomains, so hiding only for those.
      if (host === registrableDomain(DOMAIN)) continue;
      const resourceType = n.tagName === "IFRAME" ? "sub_frame" : "image";
      let onPage = 0;
      document.querySelectorAll("iframe[src], img[src]").forEach(m => {
        try {
          const v = new URL(m.getAttribute("src"), location.href);
          if (registrableDomain(v.hostname) === host) onPage++;
        } catch (_) {}
      });
      const shared = SHARED_HOSTS.some(h => host === h || host.endsWith("." + h));
      // Other distinct cross-domain sources inside the same element: only
      // the first is offered, so say so instead of implying all are blocked.
      const hosts = new Set();
      for (const m of nodes) {
        try {
          const v = new URL(m.getAttribute("src"), location.href);
          const h = registrableDomain(v.hostname);
          if (h && h !== registrableDomain(DOMAIN)) hosts.add(h);
        } catch (_) {}
      }
      return { host, resourceType, onPage, shared, otherHosts: Math.max(0, hosts.size - 1) };
    }
    return null;
  }

  // ---------- picker UI ----------
  // The bar lives in a Shadow DOM host marked translate="no" / .notranslate.
  // Page translators (Vivaldi Translate, Google Translate) walk the page's own
  // text nodes; shadow content marked notranslate is left alone, so the UI
  // (and the selector string, which must never be altered) stays as written.
  const BAR_CSS = `
    :host { all: initial; }
    #vep-bar { position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%);
      background: #1e1e24; color: #fff; font: 13px/1.5 -apple-system, "Segoe UI", sans-serif;
      padding: 10px 14px; border-radius: 10px; box-shadow: 0 8px 30px rgba(0,0,0,.45);
      max-width: min(720px, 92vw); }
    @media (max-width: 600px) { #vep-bar { left: 8px; right: 8px; bottom: 8px; transform: none; max-width: none; } }
    .vep-bar-title { font-weight: 700; margin-bottom: 2px; }
    .vep-bar-selector { font-family: Consolas, monospace; font-size: 12px; word-break: break-all; opacity: .92; margin-bottom: 8px;
      max-height: 72px; overflow-y: auto; }
    #vep-status { display: none; margin-bottom: 8px; color: #ffb37a; font-weight: 700; }
    #vep-mode { min-height: 36px; padding: 6px 10px; margin: 0 0 8px; }
    button { background: #3a3a44; color: #fff; border: 0; border-radius: 6px;
      padding: 10px 14px; min-height: 42px; margin-right: 6px; cursor: pointer; touch-action: manipulation; }
    #vep-save { background: #e95420; }
    #vep-save:disabled { opacity: .45; cursor: default; }
    #vep-net-row { display: none; margin: 0 0 8px; }
    #vep-net-row label { display: flex; gap: 8px; align-items: flex-start; cursor: pointer; }
    #vep-net { width: 20px; height: 20px; flex: 0 0 auto; margin-top: 1px; }
    #vep-crumb { font-size: 12px; opacity: .85; margin-bottom: 6px; word-break: break-all; }
    .vep-nav button { min-width: 52px; padding: 10px 8px; }
    #vep-bar { max-height: 70vh; overflow-y: auto; overscroll-behavior: contain; }
    #vep-toast { display: none; margin-top: 8px; padding-top: 8px; border-top: 1px solid #444; }
    #vep-toast .vep-toast-msg { margin-bottom: 6px; }
  `;
  function isBarTarget(el) {
    return !!el && (el === uiHost || (bar && bar.contains(el)));
  }
  function ensureBar() {
    if (bar) { mountPickerUI(); return bar; }
    uiHost = document.createElement("div");
    uiHost.id = "vep-ui-host";
    uiHost.setAttribute("translate", "no");
    uiHost.setAttribute("lang", "ja");
    uiHost.className = "notranslate";
    uiHost.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:none;display:none;";
    const shadow = uiHost.attachShadow({ mode: "open" });
    shadow.innerHTML = `<style>${BAR_CSS}</style>
      <div id="vep-bar" class="notranslate" translate="no" lang="ja">
        <div class="vep-bar-title" translate="no">要素ピッカー</div>
        <button id="vep-mode" type="button" translate="no"></button>
        <div id="vep-status" translate="no"></div>
        <div id="vep-crumb" translate="no"></div>
        <div class="vep-bar-selector" id="vep-sel" translate="no">${window.matchMedia?.("(pointer: coarse)").matches ? "タップ＝即ブロック／長押し＝範囲調整（長押しが効かないときは上の「選択のみ」に切り替えてタップ）" : "要素にカーソルを合わせてクリック（長押し＝範囲調整）"}</div>
        <div id="vep-net-row" translate="no"><label translate="no"><input id="vep-net" type="checkbox" translate="no"><span id="vep-net-label" translate="no"></span></label></div>
        <div class="vep-bar-btns vep-nav">
          <button id="vep-up" type="button" translate="no">↑ 親</button>
          <button id="vep-down" type="button" translate="no">↓ 子</button>
          <button id="vep-prev" type="button" translate="no">← 前</button>
          <button id="vep-next" type="button" translate="no">次 →</button>
        </div>
        <div class="vep-bar-btns">
          <button id="vep-save" type="button" disabled translate="no">この要素をブロック</button>
          <button id="vep-similar" type="button" translate="no" style="display:none">似た要素もまとめて</button>
          <button id="vep-cancel" type="button" translate="no">終了</button>
        </div>
        <div id="vep-toast" translate="no">
          <div class="vep-toast-msg" id="vep-toast-msg" translate="no"></div>
          <div class="vep-bar-btns">
            <button id="vep-toast-undo" type="button" translate="no">取り消し</button>
            <button id="vep-toast-broaden" type="button" translate="no">範囲を広げる</button>
            <button id="vep-toast-net" type="button" translate="no">通信も止める</button>
          </div>
        </div>
      </div>`;
    bar = shadow.querySelector("#vep-bar");
    bar.style.pointerEvents = "auto";
    pickerMount().appendChild(uiHost);
    shadow.querySelector("#vep-cancel").addEventListener("click", stopPicker);
    shadow.querySelector("#vep-up").addEventListener("click", () => navMove("up"));
    shadow.querySelector("#vep-down").addEventListener("click", () => navMove("down"));
    shadow.querySelector("#vep-prev").addEventListener("click", () => navMove("prev"));
    shadow.querySelector("#vep-next").addEventListener("click", () => navMove("next"));
    shadow.querySelector("#vep-save").addEventListener("click", () => saveCurrent({ manual: true }));
    shadow.querySelector("#vep-similar").addEventListener("click", saveSimilar);
    shadow.querySelector("#vep-toast-undo").addEventListener("click", toastUndo);
    shadow.querySelector("#vep-toast-broaden").addEventListener("click", toastBroaden);
    shadow.querySelector("#vep-toast-net").addEventListener("click", toastAddNetwork);
    shadow.querySelector("#vep-mode").addEventListener("click", togglePickMode);
    updateModeButton();
    return bar;
  }

  function crumbLabel(el) {
    const chain = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.body && chain.length < 5) {
      let part = node.tagName.toLowerCase();
      if (node.id && isStableToken(node.id)) part += "#" + node.id;
      else {
        const sc = stableClasses(node).slice(0, 2);
        if (sc.length) part += "." + sc.join(".");
      }
      chain.unshift(part);
      node = node.parentElement;
    }
    return chain.join(" > ");
  }
  function selectElement(el, opts = {}) {
    if (!opts.keepHistory) navHistory = [];
    selected = el;
    const report = candidateReport(el);
    currentCandidates = report.kept;
    currentSelector = currentCandidates[0] || "";
    bar.querySelector("#vep-crumb").textContent = crumbLabel(el);
    let text;
    if (currentCandidates.length) {
      text = currentCandidates
        .map(sel => `${DOMAIN}##${sel}（1件にマッチ）`).join("  /  ")
        + "（タップで即ブロック／長押しで範囲調整）";
    } else {
      text = "この要素だけにマッチするセレクタを作れませんでした。親や兄弟へ移動してみてください。";
    }
    if (report.dropped.length) {
      text += ` ※広すぎる候補${report.dropped.length}件は除外（`
        + report.dropped.map(d => `${d.count}件`).join("・") + "にマッチ）";
    }
    bar.querySelector("#vep-sel").textContent = text;
    bar.querySelector("#vep-save").disabled = !currentCandidates.length;
    currentNetwork = networkCandidate(el);
    const netRow = bar.querySelector("#vep-net-row");
    const netBox = bar.querySelector("#vep-net");
    netBox.checked = false;
    if (currentNetwork && netSupported !== false) {
      const kind = currentNetwork.resourceType === "sub_frame" ? "iframe" : "画像";
      let label = `通信も止める: このサイトから ${currentNetwork.host}（サブドメイン含む）への${kind}読み込みをブロック`;
      label += `（このページで同じ配信元の要素: ${currentNetwork.onPage}個）`;
      if (currentNetwork.onPage > 1) label += " ⚠ 他の要素も止まるかも";
      if (currentNetwork.shared) label += " ⚠ 共有ドメインです";
      if (currentNetwork.otherHosts) label += ` ※他にも配信元が${currentNetwork.otherHosts}件あります`;
      bar.querySelector("#vep-net-label").textContent = label;
      netRow.style.display = "block";
    } else {
      netRow.style.display = "none";
    }
    currentSimilar = similarElements(el);
    const simBtn = bar.querySelector("#vep-similar");
    if (currentSimilar.length >= 2) {
      simBtn.textContent = `似た要素${currentSimilar.length + 1}件をまとめてブロック`;
      simBtn.style.display = "";
      // Preview every target so the batch scope is visible before saving.
      for (const node of currentSimilar) node.classList.add("vep-highlight");
    } else {
      simBtn.style.display = "none";
    }
    highlight(el);
    if (currentSimilar.length >= 2) {
      for (const node of currentSimilar) node.classList.add("vep-highlight");
    }
  }
  function navSibling(el, dir) {
    let node = dir < 0 ? el.previousElementSibling : el.nextElementSibling;
    while (node) {
      const tag = node.tagName;
      let visible = true;
      try {
        const cs = getComputedStyle(node);
        visible = cs.display !== "none" && cs.visibility !== "hidden";
      } catch (_) {}
      if (visible && !["SCRIPT", "STYLE", "LINK", "META", "NOSCRIPT"].includes(tag)
          && node !== overlay && node !== uiHost) return node;
      node = dir < 0 ? node.previousElementSibling : node.nextElementSibling;
    }
    return null;
  }
  function navMove(dir) {
    if (!selected) return;
    if (dir === "down") {
      const prev = navHistory.pop();
      if (prev && prev.isConnected) selectElement(prev, { keepHistory: true });
      return;
    }
    let target = null;
    if (dir === "up") {
      const parent = selected.parentElement;
      if (parent && parent !== document.body && parent !== document.documentElement) target = parent;
    } else if (dir === "prev") target = navSibling(selected, -1);
    else if (dir === "next") target = navSibling(selected, 1);
    if (!target) return;
    navHistory.push(selected);
    selectElement(target, { keepHistory: true });
    try { target.scrollIntoView({ block: "nearest" }); } catch (_) {}
  }

  // Similar-element bulk block: siblings with the same tag, same stable
  // classes, and the same inner structure signature (child tag sequence).
  // Each element still gets its own single-match selector, saved as one
  // group so undo removes the batch — no broad multi-match selector.
  function structureSignature(el) {
    const kids = [...el.children].slice(0, 8).map(c => c.tagName).join(",");
    return `${el.tagName}|${stableClasses(el).sort().join(".")}|${kids}`;
  }
  function similarElements(el) {
    const parent = el.parentElement;
    if (!parent) return [];
    const sig = structureSignature(el);
    return [...parent.children].filter(node => {
      if (node === el || node === overlay || node === uiHost) return false;
      if (structureSignature(node) !== sig) return false;
      try {
        const cs = getComputedStyle(node);
        if (cs.display === "none" || cs.visibility === "hidden") return false;
      } catch (_) {}
      return true;
    });
  }
  let currentSimilar = [];
  async function saveSimilar() {
    if (!selected || !currentSimilar.length) return;
    const targets = [selected, ...currentSimilar];
    const selectors = [];
    for (const el of targets) {
      const sel = structuralSelector(el);
      const { count, includes } = matchInfo(el, sel);
      if (count === 1 && includes && !selectors.includes(sel)) selectors.push(sel);
    }
    if (selectors.length < 2) return;
    const result = await store.mutate(async () => {
      const state = await store.getState();
      const existing = new Map(state.rules.map(r => [r.rule, r]));
      // Re-picking an individually disabled block re-enables it instead
      // of reporting "already blocked" while the element is visible.
      const reenabled = new Set();
      for (const sel of selectors) {
        const hit = existing.get(`${DOMAIN}##${sel}`);
        if (hit?.disabled) reenabled.add(hit.groupId || hit.rule);
      }
      for (const gid of reenabled) await store.setGroupDisabled(gid, false);
      const groupId = "g" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const fresh = selectors
        .filter(sel => !existing.has(`${DOMAIN}##${sel}`))
        .map(sel => ({ domain: DOMAIN, selector: sel, rule: `${DOMAIN}##${sel}`, groupId, createdAt: Date.now() }));
      if (fresh.length) await store.addGroup(fresh);
      return { groupId: fresh.length ? groupId : ([...reenabled][0] || null),
        duplicate: !fresh.length && !reenabled.size,
        reenabled: reenabled.size > 0, count: fresh.length + reenabled.size };
    });
    await applyRules();
    lastSaved = { ...result, element: selected, network: null };
    showToast(result.duplicate ? "既にブロック済みです"
      : result.reenabled && !result.count ? "無効だったブロックを有効に戻しました"
      : `似た要素${result.count}件をブロックしました`, result);
    clearHighlight();
  }
  function highlight(el) {
    clearHighlight();
    hovered = el;
    if (el) el.classList.add("vep-highlight");
  }
  function clearHighlight() {
    document.querySelectorAll(".vep-highlight").forEach(e => e.classList.remove("vep-highlight"));
  }

  // Save the current selection as one group. Returns what actually happened
  // so the toast can undo exactly this group (never an older rule).
  let lastSaved = null;
  async function saveCurrent(opts = {}) {
    if (!selected || !currentCandidates.length) return null;
    const el = selected;
    const network = currentNetwork;
    const wantNetwork = opts.manual && network && netSupported !== false
      && bar.querySelector("#vep-net").checked
      ? { host: network.host, resourceType: network.resourceType } : null;
    // Re-validate at save time: the page may have changed since selection.
    let candidates = currentCandidates.filter(sel => {
      const { count, includes } = matchInfo(el, sel);
      return count === 1 && includes;
    });
    if (!candidates.length) candidates = candidateSelectors(el);
    if (!candidates.length) return null;
    const result = await store.mutate(async () => {
      const state = await store.getState();
      const existing = new Map(state.rules.map(r => [r.rule, r]));
      const reenabled = new Set();
      for (const sel of candidates) {
        const hit = existing.get(`${DOMAIN}##${sel}`);
        if (hit?.disabled) reenabled.add(hit.groupId || hit.rule);
      }
      for (const gid of reenabled) await store.setGroupDisabled(gid, false);
      const groupId = "g" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const fresh = candidates
        .filter(sel => !existing.has(`${DOMAIN}##${sel}`))
        .map(sel => {
          const rule = { domain: DOMAIN, selector: sel, rule: `${DOMAIN}##${sel}`, groupId, createdAt: Date.now() };
          if (wantNetwork) rule.network = wantNetwork;
          return rule;
        });
      if (fresh.length) await store.addGroup(fresh);
      return { groupId: fresh.length ? groupId : ([...reenabled][0] || null),
        duplicate: !fresh.length && !reenabled.size, reenabled: reenabled.size > 0 };
    });
    await applyRules();
    lastSaved = { ...result, element: el, network };
    if (opts.manual) { stopPicker(); return lastSaved; }
    showToast(result.duplicate ? "既にブロック済みです"
      : result.reenabled ? "無効だったブロックを有効に戻しました" : "ブロックしました", result);
    return lastSaved;
  }
  function showToast(message, result) {
    const toast = bar.querySelector("#vep-toast");
    bar.querySelector("#vep-toast-msg").textContent = message;
    bar.querySelector("#vep-toast-undo").style.display = result?.groupId ? "" : "none";
    bar.querySelector("#vep-toast-broaden").style.display = result?.groupId ? "" : "none";
    const netBtn = bar.querySelector("#vep-toast-net");
    netBtn.style.display = result?.groupId && lastSaved?.network && netSupported !== false ? "" : "none";
    if (lastSaved?.network) {
      netBtn.textContent = `通信も止める（${lastSaved.network.host}）`;
    }
    toast.style.display = "block";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.style.display = "none"; }, 8000);
  }
  function hideToast() {
    clearTimeout(toastTimer);
    const toast = bar?.querySelector("#vep-toast");
    if (toast) toast.style.display = "none";
  }
  async function toastUndo() {
    if (!lastSaved?.groupId) return;
    const { groupId, element } = lastSaved;
    lastSaved = null;
    hideToast();
    await store.mutate(() => store.deleteGroup(groupId));
    await applyRules();
    if (element?.isConnected) selectElement(element);
  }
  async function toastBroaden() {
    if (!lastSaved?.groupId) return;
    const { groupId, element } = lastSaved;
    lastSaved = null;
    hideToast();
    await store.mutate(() => store.deleteGroup(groupId));
    await applyRules();
    const parent = element?.parentElement;
    if (parent && parent !== document.body && parent !== document.documentElement) {
      navHistory = element.isConnected ? [element] : [];
      selectElement(parent, { keepHistory: true });
    } else if (element?.isConnected) {
      selectElement(element);
    }
  }
  async function toastAddNetwork() {
    if (!lastSaved?.groupId || !lastSaved.network) return;
    const { groupId, network } = lastSaved;
    await store.mutate(async () => {
      const state = await store.getState();
      const group = state.rules.filter(r => r.groupId === groupId);
      for (const r of group) r.network = { host: network.host, resourceType: network.resourceType };
      if (group.length) await store.addGroup(group);
    });
    bar.querySelector("#vep-toast-net").style.display = "none";
    bar.querySelector("#vep-toast-msg").textContent = `通信も止めました（${network.host}）`;
  }

  // ---------- picker overlay (intercepts ALL page interaction while picking) ----------
  // Critical overlay styles are inline, not only in picker.css: if the
  // stylesheet fails to apply (seen on mobile), an unstyled overlay covers
  // nothing, taps fall through to the page, and long-press starts text
  // selection instead of picking. Picking is therefore also handled at
  // document level (see onDocumentPick), with the overlay as a visual layer.
  function pickerMount() {
    // In fullscreen (e.g. a video ad), only descendants of the fullscreen
    // element are rendered — mount there or the picker is invisible.
    return document.fullscreenElement || document.documentElement;
  }
  function mountPickerUI() {
    const mount = pickerMount();
    if (overlay && overlay.parentNode !== mount) mount.appendChild(overlay);
    if (uiHost && uiHost.parentNode !== mount) mount.appendChild(uiHost);
  }
  function ensureOverlay() {
    if (overlay) { mountPickerUI(); return overlay; }
    overlay = document.createElement("div");
    overlay.id = "vep-overlay";
    overlay.setAttribute("translate", "no");
    overlay.className = "notranslate";
    overlay.style.cssText = [
      "position:fixed", "inset:0", "z-index:2147483646",
      "background:rgba(233,84,32,0.04)", "cursor:crosshair",
      "touch-action:none", "user-select:none", "-webkit-user-select:none",
      "-webkit-touch-callout:none", "-webkit-tap-highlight-color:transparent",
    ].join(";");
    overlay.addEventListener("pointermove", onOverlayMove, true);
    overlay.addEventListener("pointerdown", onOverlayPick, true);
    overlay.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); }, true);
    overlay.addEventListener("touchstart", (e) => { e.preventDefault(); }, { capture: true, passive: false });
    pickerMount().appendChild(overlay);
    return overlay;
  }
  function elementUnderPoint(x, y) {
    overlay.style.display = "none";
    if (uiHost) uiHost.style.display = "none";
    const el = document.elementFromPoint(x, y);
    overlay.style.display = "block";
    if (uiHost) uiHost.style.display = "block";
    return el;
  }
  function onOverlayMove(e) {
    e.preventDefault();
    const el = elementUnderPoint(e.clientX, e.clientY);
    if (el && el !== overlay && !isBarTarget(el)) highlight(el);
  }
  function onOverlayPick(e) {
    e.preventDefault();
    e.stopPropagation();
    const el = elementUnderPoint(e.clientX, e.clientY);
    if (el && el !== overlay && !isBarTarget(el)) selectElement(el);
  }
  // Belt-and-braces: while picking, no page element may receive any activation event.
  // EXEMPTION (v1.3.1 fix): the overlay and the picker bar themselves must be
  // allowed through — this listener sits on document in the capture phase, so
  // without the exemption it stopped the overlay's own pointerdown handler
  // before it could ever run, and nothing could be selected.
  function blockPageEvent(e) {
    if (!picking) return;
    if (e.target === overlay || isBarTarget(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  }
  // Pick at document level, in capture phase, before the page sees the tap.
  // This works even where the overlay does not cover the tap (stylesheet not
  // applied, top-layer/fullscreen quirks, elements above the overlay).
  // Selection happens on pointerdown, so a long-press has already picked
  // before the browser can start text selection; selectstart/contextmenu
  // are blocked below for the rest of the press.
  let press = null;
  let lastPointerAt = 0;
  const LONG_PRESS_MS = 450;
  function beginPress(pointerId, x, y, button, source) {
    const el = elementUnderPoint(x, y);
    if (!el || el === overlay || isBarTarget(el)) return;
    selectElement(el);
    setStatus("");
    const p = { pointerId, x, y, time: Date.now(), element: el,
      button: button ?? 0, source, long: false, timer: null };
    press = p;
    // Fire at the threshold while still holding, so a long-press is
    // visibly (and haptically) recognised instead of feeling dead —
    // on Android nothing changing at the threshold read as "long-press
    // does not work".
    p.timer = setTimeout(() => {
      if (press !== p) return;
      p.long = true;
      try { navigator.vibrate?.(30); } catch (_) {}
      setStatus("長押し認識: 範囲調整モード（離してもブロックされません）");
    }, LONG_PRESS_MS);
  }
  function endPress(pointerId, x, y) {
    const p = press;
    press = null;
    if (p?.timer) clearTimeout(p.timer);
    if (!p || p.pointerId !== pointerId || p.button !== 0) return;
    const moved = Math.hypot(x - p.x, y - p.y);
    const held = Date.now() - p.time;
    if (pickMode === "select" || p.long || moved > 12 || held >= LONG_PRESS_MS) {
      if (pickMode === "select") setStatus("選択中: 範囲を調整して「この要素をブロック」を押してください");
      return;
    }
    const el = elementUnderPoint(x, y);
    if (el !== p.element || selected !== p.element) return;
    saveCurrent({});
  }
  function cancelPress() {
    if (press?.timer) clearTimeout(press.timer);
    press = null;
  }
  function onDocumentPick(e) {
    if (!picking || isBarTarget(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    lastPointerAt = Date.now();
    if (press && press.pointerId !== e.pointerId) { cancelPress(); return; } // multi-touch cancels
    beginPress(e.pointerId, e.clientX, e.clientY, e.button, "pointer");
  }
  // One-tap block: a quick tap (small movement, primary button, same
  // element) saves immediately and shows the undo toast. A long-press
  // only previews, leaving room to adjust the range with the nav buttons
  // and save manually — that is also how the network checkbox is reached.
  // In select mode every tap only previews.
  function onDocumentRelease(e) {
    if (!picking || isBarTarget(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    lastPointerAt = Date.now();
    endPress(e.pointerId, e.clientX, e.clientY);
  }
  function onDocumentCancel() { cancelPress(); }
  // Touch fallback: if pointer events do not fire (seen on some Android
  // Vivaldi setups, where long-press then never registers), drive the
  // same press logic from touch events. When pointer events do fire
  // they arrive first, and the recent-pointer guard keeps touch from
  // double-handling the same tap.
  function onDocumentTouchStart(e) {
    if (!picking || isBarTarget(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    if (press || Date.now() - lastPointerAt < 700) return;
    const t = e.changedTouches?.[0];
    if (t) beginPress("touch:" + t.identifier, t.clientX, t.clientY, 0, "touch");
  }
  function onDocumentTouchEnd(e) {
    if (!picking || isBarTarget(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    if (!press || press.source !== "touch") return;
    const t = [...(e.changedTouches || [])]
      .find(c => "touch:" + c.identifier === press.pointerId);
    if (t) endPress(press.pointerId, t.clientX, t.clientY);
  }
  function onDocumentTouchMove(e) {
    if (!picking || isBarTarget(e.target)) return;
    // Stop scroll takeover, which cancels the press (pointercancel)
    // before a long-press can register.
    e.preventDefault();
    e.stopPropagation();
  }
  function onFullscreenChange() { if (picking) mountPickerUI(); }

  function onKey(e) {
    if (!picking) return;
    if (e.key === "Escape") stopPicker();
    else if (e.key === "ArrowUp") { e.preventDefault(); navMove("up"); }
    else if (e.key === "ArrowDown") { e.preventDefault(); navMove("down"); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); navMove("prev"); }
    else if (e.key === "ArrowRight") { e.preventDefault(); navMove("next"); }
  }

  const BLOCKED_EVENTS = ["click", "dblclick", "mousedown", "mouseup",
    "submit", "contextmenu", "selectstart", "dragstart"];
  function startPicker() {
    if (picking) return;
    picking = true;
    ensureBar();
    ensureOverlay();
    mountPickerUI();
    overlay.style.display = "block";
    uiHost.style.display = "block";
    document.documentElement.classList.add("vep-picking");
    try { window.getSelection()?.removeAllRanges(); } catch (_) {}
    if (netSupported === null) {
      try {
        chrome.runtime.sendMessage({ type: "VEP_NET_SUPPORTED" }, (res) => {
          netSupported = !!res?.supported;
          if (selected) selectElement(selected, { keepHistory: true });
        });
      } catch (_) { netSupported = false; }
    }
    document.addEventListener("pointerdown", onDocumentPick, true);
    document.addEventListener("pointerup", onDocumentRelease, true);
    document.addEventListener("pointercancel", onDocumentCancel, true);
    document.addEventListener("touchstart", onDocumentTouchStart, { capture: true, passive: false });
    document.addEventListener("touchend", onDocumentTouchEnd, { capture: true, passive: false });
    document.addEventListener("touchcancel", onDocumentCancel, { capture: true, passive: false });
    document.addEventListener("touchmove", onDocumentTouchMove, { capture: true, passive: false });
    for (const t of BLOCKED_EVENTS) {
      document.addEventListener(t, blockPageEvent, true);
    }
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("fullscreenchange", onFullscreenChange, true);
  }
  function stopPicker() {
    picking = false;
    selected = null;
    currentSelector = "";
    currentCandidates = [];
    currentNetwork = null;
    clearHighlight();
    if (uiHost) uiHost.style.display = "none";
    if (overlay) overlay.style.display = "none";
    document.documentElement.classList.remove("vep-picking");
    cancelPress();
    setStatus("");
    hideToast();
    document.removeEventListener("pointerdown", onDocumentPick, true);
    document.removeEventListener("pointerup", onDocumentRelease, true);
    document.removeEventListener("pointercancel", onDocumentCancel, true);
    document.removeEventListener("touchstart", onDocumentTouchStart, { capture: true, passive: false });
    document.removeEventListener("touchend", onDocumentTouchEnd, { capture: true, passive: false });
    document.removeEventListener("touchcancel", onDocumentCancel, { capture: true, passive: false });
    document.removeEventListener("touchmove", onDocumentTouchMove, { capture: true, passive: false });
    for (const t of BLOCKED_EVENTS) {
      document.removeEventListener(t, blockPageEvent, true);
    }
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("fullscreenchange", onFullscreenChange, true);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "VEP_PING") sendResponse?.({ ok: true, version: VEP_VERSION });
    if (msg?.type === "VEP_START") { startPicker(); sendResponse?.({ ok: true, version: VEP_VERSION }); }
    if (msg?.type === "VEP_APPLY") applyRules();
    if (msg?.type === "VEP_COUNT" && Array.isArray(msg.selectors)) {
      // Popup uses this to flag already-saved rules that match many elements
      // on the current page (e.g. broad rules saved before v1.5).
      const counts = {};
      for (const sel of msg.selectors) {
        try { counts[sel] = document.querySelectorAll(sel).length; }
        catch (_) { counts[sel] = -1; }
      }
      sendResponse({ counts });
    }
  });

  applyRules();
})();
