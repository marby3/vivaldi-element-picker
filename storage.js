// Shared rule storage for content script, popup, and background worker.
//
// Rules are stored one group per key ("g:<groupId>") instead of one big
// "rules" array: chrome.storage.sync caps each item at 8KB, which a single
// array of long structural selectors reaches quickly. The legacy "rules"
// array is still read (migration) and removed on the next full rewrite.
//
// Sync is authoritative. If a sync write fails (quota), everything moves to
// local and a local-only flag is set, so readers never see a stale sync copy
// shadowing newer local rules. A later successful sync write clears it.
(() => {
  const GROUP_PREFIX = "g:";
  const PAUSED_KEY = "pausedDomains";
  const LOCAL_ONLY_KEY = "vepLocalOnly";
  let queue = Promise.resolve();

  function collect(data) {
    const rules = [];
    for (const [key, value] of Object.entries(data || {})) {
      if (key.startsWith(GROUP_PREFIX) && Array.isArray(value)) rules.push(...value);
    }
    if (Array.isArray(data?.rules)) rules.push(...data.rules);
    return {
      rules,
      pausedDomains: Array.isArray(data?.[PAUSED_KEY]) ? data[PAUSED_KEY] : [],
    };
  }
  async function readArea(area) {
    try { return collect(await chrome.storage[area].get(null)); }
    catch (_) { return { rules: [], pausedDomains: [] }; }
  }
  async function isLocalOnly() {
    try {
      const d = await chrome.storage.local.get({ [LOCAL_ONLY_KEY]: false });
      return !!d[LOCAL_ONLY_KEY];
    } catch (_) { return false; }
  }
  async function getState() {
    if (await isLocalOnly()) return readArea("local");
    const sync = await readArea("sync");
    if (sync.rules.length || sync.pausedDomains.length) return sync;
    // Nothing in sync: fall back to local (old fallback writes, or sync off).
    const local = await readArea("local");
    return local.rules.length || local.pausedDomains.length ? local : sync;
  }
  function groupEntries(rules) {
    const byGroup = new Map();
    for (const r of rules) {
      const id = r.groupId || r.rule;
      if (!byGroup.has(id)) byGroup.set(id, []);
      byGroup.get(id).push(r);
    }
    const entries = {};
    for (const [id, list] of byGroup) entries[GROUP_PREFIX + id] = list;
    return entries;
  }
  async function writeArea(area, entries) {
    await chrome.storage[area].set(entries);
  }
  async function removeKeys(area, keys) {
    if (keys.length) { try { await chrome.storage[area].remove(keys); } catch (_) {} }
  }
  async function staleKeys(area, keep) {
    try {
      const all = await chrome.storage[area].get(null);
      return Object.keys(all).filter(k =>
        (k.startsWith(GROUP_PREFIX) && !(k in keep)) || k === "rules");
    } catch (_) { return []; }
  }
  // Full rewrite (cleanup, clear, pause changes). Rare; group add/delete
  // below touch single keys and are safe against concurrent tabs.
  async function replaceAll(state) {
    const entries = { ...groupEntries(state.rules), [PAUSED_KEY]: state.pausedDomains };
    if (!(await isLocalOnly())) {
      try {
        await writeArea("sync", entries);
        await removeKeys("sync", await staleKeys("sync", entries));
        return;
      } catch (_) { /* fall through to local-only */ }
    }
    await writeArea("local", { ...entries, [LOCAL_ONLY_KEY]: true });
    await removeKeys("local", await staleKeys("local", entries));
    await removeKeys("sync", await staleKeys("sync", {}));
    try { await chrome.storage.sync.remove(PAUSED_KEY); } catch (_) {}
  }
  async function writeGroup(groupRules) {
    if (!groupRules.length) return;
    const id = groupRules[0].groupId || groupRules[0].rule;
    const entries = { [GROUP_PREFIX + id]: groupRules };
    if (!(await isLocalOnly())) {
      try { await writeArea("sync", entries); return; } catch (_) {}
    }
    await writeArea("local", { ...entries, [LOCAL_ONLY_KEY]: true });
  }
  const addGroup = writeGroup;
  // Enable/disable one group without deleting it (v0.10). Disabled rules
  // stay saved but are skipped by hiding, network blocking, and .txt
  // export; they are kept in JSON backups with their disabled flag.
  async function setGroupDisabled(groupId, disabled) {
    const state = await getState();
    const group = state.rules.filter(r => (r.groupId || r.rule) === groupId);
    if (!group.length) return false;
    const updated = group.map(r => {
      const copy = { ...r };
      if (disabled) copy.disabled = true; else delete copy.disabled;
      return copy;
    });
    // If the group still lives in the legacy array, a single-key write
    // would duplicate it on read — rewrite the whole state instead.
    let legacy = false;
    for (const area of ["sync", "local"]) {
      try {
        const d = await chrome.storage[area].get("rules");
        if (Array.isArray(d?.rules)
          && d.rules.some(r => (r.groupId || r.rule) === groupId)) legacy = true;
      } catch (_) {}
    }
    if (legacy) {
      let i = 0;
      await replaceAll({
        rules: state.rules.map(r =>
          (r.groupId || r.rule) === groupId ? updated[i++] : r),
        pausedDomains: state.pausedDomains,
      });
    } else {
      await writeGroup(updated);
    }
    return true;
  }
  async function deleteGroup(groupId) {
    const key = GROUP_PREFIX + groupId;
    await removeKeys("sync", [key]);
    await removeKeys("local", [key]);
    // Legacy array may still hold this group; rewrite without it if so.
    const state = await getState();
    if (state.rules.some(r => (r.groupId || r.rule) === groupId)) {
      await replaceAll({
        rules: state.rules.filter(r => (r.groupId || r.rule) !== groupId),
        pausedDomains: state.pausedDomains,
      });
    }
  }
  async function setPaused(domain, paused) {
    const state = await getState();
    const set = new Set(state.pausedDomains);
    if (paused) set.add(domain); else set.delete(domain);
    await replaceAll({ rules: state.rules, pausedDomains: [...set] });
  }
  // Serialize mutations within this context (rapid one-tap saves, undo).
  function mutate(fn) {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  }

  globalThis.VEPStorage = { getState, replaceAll, addGroup, deleteGroup, setPaused, setGroupDisabled, mutate };
})();
