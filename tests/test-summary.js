// Popup summary + status badges: totals, active-on-this-page count,
// badge labels, and active-first sorting.
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const base = path.join(__dirname, "..") + "/";
const html = fs.readFileSync(base + "popup.html", "utf8")
  .replace(/<script src="[^"]+"><\/script>/g, "");
const dom = new JSDOM(html, { url: "https://example.com/", runScripts: "outside-only" });
const { window } = dom;
const seed = {
  "g:a": [{ domain: "example.com", selector: "#ad", rule: "example.com###ad", groupId: "a", createdAt: 3 }],
  "g:b": [{ domain: "example.com", selector: ".gone", rule: "example.com##.gone", groupId: "b", createdAt: 2 }],
  "g:c": [{ domain: "example.com", selector: ".off", rule: "example.com##.off", groupId: "c", createdAt: 1, disabled: true }],
  "g:d": [{ domain: "other.com", selector: ".x", rule: "other.com##.x", groupId: "d", createdAt: 1 }],
  pausedDomains: [],
};
const area = { get: async (a) => a === null ? { ...seed } : {}, set: async () => {}, remove: async () => {} };
window.chrome = {
  storage: { sync: area, local: area, onChanged: { addListener: () => {} } },
  runtime: {
    getManifest: () => ({ version: "0.13.0" }),
    sendMessage: (m, cb) => cb && cb({ supported: true }),
    getURL: (p) => "chrome-extension://x/" + p,
  },
  tabs: {
    query: async () => [{ id: 1, url: "https://example.com/article" }],
    sendMessage: async () => ({ counts: { "#ad": 2, ".gone": 0, ".off": 1 } }),
    create: async () => {},
  },
};
window.eval(fs.readFileSync(base + "storage.js", "utf8"));
window.eval(fs.readFileSync(base + "popup.js", "utf8"));
setTimeout(() => {
  const doc = window.document;
  const summary = doc.getElementById("summary").textContent;
  const badges = [...doc.querySelectorAll("#list-current .status")].map(e => e.textContent);
  const order = [...doc.querySelectorAll("#list-current code")].map(e => e.textContent);
  console.log("summary:", summary);
  console.log("badges:", badges.join(" | "));
  console.log("order:", order.join(" | "));
  const ok = summary.includes("全4件") && summary.includes("動作中 1件") && summary.includes("2要素")
    && badges[0].includes("動作中 2件") && badges[1].includes("このページに無し") && badges[2].includes("無効中")
    && order[0].includes("#ad");
  console.log(ok ? "ALL PASS" : "FAIL");
  process.exit(ok ? 0 : 1);
}, 300);
