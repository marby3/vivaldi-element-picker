// Self-update for folder (load-unpacked) installs, e.g. Android Vivaldi
// where installing a .crx needs split-screen drag-and-drop.
//
// Flow: fetch the signed update manifest from GitHub, verify its RSA
// signature with the embedded public key (same key that signs the CRX),
// download each file, verify SHA-256 against the manifest, write the
// files into the extension's own folder (File System Access API; the
// folder is picked once and the handle kept in IndexedDB), then reload.
//
// Only active for development (unpacked) installs. Store/CRX installs
// update through their own mechanism, and the store package excludes
// this file entirely (remote-code policy).
(() => {
  const MANIFEST_URL = "https://raw.githubusercontent.com/marby3/vivaldi-element-picker/main/dist/update-manifest.json";
  const SIG_URL = MANIFEST_URL + ".sig";
  const PUBLIC_KEY_B64 = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAvR97yT4NZozrijB/4DLMfOxv359BroSiojvet1IxGmnY6vv28To9eY8552FX6g5+X1jFc3XX6x8gkm7UJbk6Oxz40HoEjXtL4cRPkGZRDQGT/JNp2cx7UlBrOiCemSFyCJJtPg4n9nbNbfngdxO9pjhPGeajVLt2m7dvVOouFNtmU34ljXHc0n1rB3V8YBjuGUjCa7PnP2jISTvgumwLJUfqlHjX3+KfHID9/9l8QNrVBl0E7JisVA4uGPp5Nfp24u8eZvCsympbPxtCRBq3RZkp4ziASDigOt1m14FEM7YTyhRuzeruDbDbg4M86DAAcybz+a/Unmm3wL+TAflwVwIDAQAB";
  const ALLOWED_PATH = /^(manifest\.json|background\.js|content\.js|picker\.css|popup\.html|popup\.js|storage\.js|updater\.js|updater\.html|README\.md|icons\/icon(16|32|48|128)\.png)$/;

  const btn = document.getElementById("self-update");
  const note = document.getElementById("self-update-note");
  if (!btn) return;
  const say = (t) => { if (note) note.textContent = t; };

  function b64ToBytes(b64) {
    const bin = atob(b64.replace(/\s/g, ""));
    return Uint8Array.from(bin, c => c.charCodeAt(0));
  }
  function versionParts(v) { return String(v).split(".").map(n => parseInt(n, 10) || 0); }
  function isNewer(a, b) {
    const pa = versionParts(a), pb = versionParts(b);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
    }
    return false;
  }
  async function sha256Hex(buf) {
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
  }
  async function fetchSignedManifest() {
    // Cache-bust: raw.githubusercontent serves up to 5 minutes stale.
    const bust = "?t=" + Date.now();
    const [manifestRes, sigRes] = await Promise.all([
      fetch(MANIFEST_URL + bust, { cache: "no-store" }),
      fetch(SIG_URL + bust, { cache: "no-store" }),
    ]);
    if (!manifestRes.ok || !sigRes.ok) throw new Error("更新情報を取得できませんでした");
    const manifestBytes = await manifestRes.arrayBuffer();
    const signature = b64ToBytes(await sigRes.text());
    const key = await crypto.subtle.importKey(
      "spki", b64ToBytes(PUBLIC_KEY_B64),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5", key, signature, manifestBytes);
    if (!ok) throw new Error("更新情報の署名検証に失敗しました（中止）");
    return JSON.parse(new TextDecoder().decode(manifestBytes));
  }

  // IndexedDB: keep the picked folder handle between popup opens.
  function idb(mode, fn) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open("vep-updater", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("handles");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction("handles", mode);
        const req = fn(tx.objectStore("handles"));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      };
    });
  }
  const loadHandle = () => idb("readonly", s => s.get("dir")).catch(() => null);
  const saveHandle = (h) => idb("readwrite", s => s.put(h, "dir")).catch(() => {});

  async function pickFolder() {
    if (!window.showDirectoryPicker) {
      throw new Error("このブラウザはフォルダ選択（File System Access）に未対応です");
    }
    say("拡張機能のフォルダ（manifest.json がある場所）を選んでください。");
    const handle = await window.showDirectoryPicker({ mode: "readwrite" });
    // Sanity check: it should look like this extension's folder.
    try {
      const fh = await handle.getFileHandle("manifest.json");
      const manifest = JSON.parse(await (await fh.getFile()).text());
      if (!String(manifest.name || "").includes("Element Picker")) {
        throw new Error("選んだフォルダはこの拡張のものではないようです");
      }
    } catch (e) {
      if (e?.name === "NotFoundError") {
        throw new Error("manifest.json が無いフォルダです。拡張のフォルダを選んでください");
      }
      throw e;
    }
    await saveHandle(handle);
    return handle;
  }
  async function ensureFolder() {
    let handle = await loadHandle();
    if (handle) {
      const perm = await handle.queryPermission?.({ mode: "readwrite" }).catch(() => "denied");
      if (perm === "granted") return handle;
      const req = await handle.requestPermission?.({ mode: "readwrite" }).catch(() => "denied");
      if (req === "granted") return handle;
    }
    return pickFolder();
  }
  async function writeFile(dir, path, buf) {
    const parts = path.split("/");
    let node = dir;
    for (const part of parts.slice(0, -1)) {
      node = await node.getDirectoryHandle(part, { create: true });
    }
    const fh = await node.getFileHandle(parts[parts.length - 1], { create: true });
    const writable = await fh.createWritable();
    await writable.write(buf);
    await writable.close();
  }

  async function runUpdate() {
    btn.disabled = true;
    try {
      // Folder pick / permission re-grant needs transient user
      // activation, so do it first, while the click still counts.
      const dir = await ensureFolder();
      say("更新を確認しています…");
      const manifest = await fetchSignedManifest();
      const current = chrome.runtime.getManifest().version;
      if (!isNewer(manifest.version, current)) {
        say(`最新版です（v${current}）。`);
        return;
      }
      say(`v${manifest.version} が見つかりました。ファイルを検証して書き込みます…`);
      const entries = Object.entries(manifest.files || {});
      for (const [path] of entries) {
        if (!ALLOWED_PATH.test(path)) throw new Error(`不正なファイルパス: ${path}`);
      }
      // Download and verify everything BEFORE touching the folder.
      const downloads = [];
      for (const [path, info] of entries) {
        const url = String(info.url || "");
        if (!url.startsWith("https://raw.githubusercontent.com/marby3/vivaldi-element-picker/")) {
          throw new Error(`不正な取得先: ${url}`);
        }
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) throw new Error(`${path} を取得できませんでした`);
        const buf = await res.arrayBuffer();
        if (await sha256Hex(buf) !== info.sha256) {
          throw new Error(`${path} のハッシュ検証に失敗しました（中止）`);
        }
        downloads.push([path, buf]);
      }
      for (const [path, buf] of downloads) await writeFile(dir, path, buf);
      // Read back: confirm the folder we wrote really is at the new
      // version (catches picking a different copy of the folder).
      const fh = await dir.getFileHandle("manifest.json");
      const written = JSON.parse(await (await fh.getFile()).text());
      if (written.version !== manifest.version) {
        throw new Error(`書き込み先フォルダの版数が v${written.version} のままです。読み込んでいるフォルダと違う可能性があります`);
      }
      say(`v${manifest.version} に更新しました。再読み込みします…`);
      setTimeout(() => chrome.runtime.reload(), 600);
    } catch (e) {
      if (e?.name === "AbortError") say("キャンセルしました。");
      else say(`更新できませんでした: ${e?.message || e}`);
    } finally {
      btn.disabled = false;
    }
  }

  // Only unpacked installs need this; hide it elsewhere.
  try {
    chrome.management?.getSelf?.((self) => {
      if (self && self.installType !== "development") {
        btn.style.display = "none";
        if (note) note.style.display = "none";
      }
    });
  } catch (_) {}
  say(`現在のバージョン: v${chrome.runtime.getManifest().version}`);
  btn.addEventListener("click", runUpdate);
})();
