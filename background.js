/* global chrome */

const STORAGE_KEY = "extensions";
const ALERTS_KEY = "pageAlerts";
const INIT_KEY = "initialized";
const MAX_ALERTS = 50;

let newCountCache = 0;
let alertCountCache = 0;

function countNew(entries) {
  return Object.values(entries).filter((e) => e.isNew).length;
}

function storageGet(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.get(keys, (result) => resolve(result || {}));
  });
}

function storageSet(items) {
  return new Promise((resolve) => {
    chrome.storage.local.set(items, () => resolve());
  });
}

async function getState() {
  const result = await storageGet([STORAGE_KEY, INIT_KEY]);
  return {
    entries: result[STORAGE_KEY] || {},
    initialized: result[INIT_KEY] || false
  };
}

async function setState(entries, initialized = true) {
  await storageSet({
    [STORAGE_KEY]: entries,
    [INIT_KEY]: initialized
  });
  newCountCache = countNew(entries);
  updateBadge();
}

async function getAlerts() {
  const result = await storageGet(ALERTS_KEY);
  return result[ALERTS_KEY] || [];
}

async function setAlerts(alerts) {
  await storageSet({ [ALERTS_KEY]: alerts });
  alertCountCache = alerts.length;
  updateBadge();
}

function updateBadge() {
  let text = "";
  let color = "#E76F51";

  if (newCountCache > 0) {
    text = String(newCountCache);
    color = "#E76F51";
  } else if (alertCountCache > 0) {
    text = "!";
    color = "#D97706";
  }

  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeText({ text });
}

function normalizeExtensionInfo(info, isNew, permissionWarnings) {
  return {
    id: info.id,
    name: info.name,
    version: info.version,
    enabled: info.enabled,
    installType: info.installType,
    updateUrl: info.updateUrl || "",
    permissions: info.permissions || [],
    hostPermissions: info.hostPermissions || [],
    permissionWarnings: permissionWarnings || [],
    type: info.type,
    isNew,
    lastSeen: Date.now()
  };
}

function levelRank(level) {
  if (level === "high") return 2;
  if (level === "medium") return 1;
  return 0;
}

const MAX_DIFF_ITEMS = 40;

function mergeDiff(prev, incoming) {
  const safePrev = prev || { added: [], removed: [], attributes: [], text: [], overflow: {} };
  const safeNext = incoming || { added: [], removed: [], attributes: [], text: [], overflow: {} };

  const mergeList = (a, b) => {
    const combined = [...(a || []), ...(b || [])];
    return combined.slice(0, MAX_DIFF_ITEMS);
  };

  const overflow = {
    added: (safePrev.overflow?.added || 0) + (safeNext.overflow?.added || 0),
    removed: (safePrev.overflow?.removed || 0) + (safeNext.overflow?.removed || 0),
    attributes: (safePrev.overflow?.attributes || 0) + (safeNext.overflow?.attributes || 0),
    text: (safePrev.overflow?.text || 0) + (safeNext.overflow?.text || 0)
  };

  return {
    added: mergeList(safePrev.added, safeNext.added),
    removed: mergeList(safePrev.removed, safeNext.removed),
    attributes: mergeList(safePrev.attributes, safeNext.attributes),
    text: mergeList(safePrev.text, safeNext.text),
    overflow
  };
}

function mergeSecurity(prev, incoming) {
  const safePrev = prev || { scripts: [], iframes: [], forms: [], inputs: [], urlChanges: [], actionChanges: [], inlineHandlers: 0 };
  const safeNext = incoming || { scripts: [], iframes: [], forms: [], inputs: [], urlChanges: [], actionChanges: [], inlineHandlers: 0 };
  const mergeList = (a, b, limit = 30) => {
    const combined = [...(a || []), ...(b || [])];
    return combined.slice(0, limit);
  };
  return {
    scripts: mergeList(safePrev.scripts, safeNext.scripts, 20),
    iframes: mergeList(safePrev.iframes, safeNext.iframes, 10),
    forms: mergeList(safePrev.forms, safeNext.forms, 10),
    inputs: mergeList(safePrev.inputs, safeNext.inputs, 10),
    urlChanges: mergeList(safePrev.urlChanges, safeNext.urlChanges, 20),
    actionChanges: mergeList(safePrev.actionChanges, safeNext.actionChanges, 10),
    inlineHandlers: (safePrev.inlineHandlers || 0) + (safeNext.inlineHandlers || 0)
  };
}

function normalizeAlert(payload) {
  return {
    id: payload.id || `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    url: String(payload.url || ""),
    hostname: String(payload.hostname || ""),
    title: String(payload.title || payload.hostname || payload.url || "Unknown"),
    timestamp: payload.timestamp || Date.now(),
    level: payload.level || "low",
    reasons: Array.isArray(payload.reasons) ? payload.reasons.slice(0, 6) : [],
    counts: payload.counts || { added: 0, removed: 0, attributes: 0, text: 0 },
    topTags: Array.isArray(payload.topTags) ? payload.topTags.slice(0, 3) : [],
    evidence: payload.evidence || {},
    diff: payload.diff || { added: [], removed: [], attributes: [], text: [], overflow: {} },
    security: payload.security || { scripts: [], iframes: [], forms: [], inputs: [], urlChanges: [], actionChanges: [], inlineHandlers: 0 },
    sourceExtensions: Array.isArray(payload.sourceExtensions) ? payload.sourceExtensions : []
  };
}

function normalizeInternalOrigin(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "chrome-extension:" && parsed.protocol !== "moz-extension:") {
      return null;
    }
    return `${parsed.origin}/`;
  } catch (error) {
    return null;
  }
}

function normalizeOriginPattern(pattern) {
  if (!pattern) return "";
  let value = String(pattern);
  if (value.endsWith("/*")) {
    value = value.slice(0, -1);
  }
  if (!value.endsWith("/")) {
    value += "/";
  }
  return value;
}

function matchInternalOrigin(extension, origin) {
  if (!origin) return false;
  const hostPerms = extension.hostPermissions || [];
  for (const pattern of hostPerms) {
    if (!pattern.startsWith("chrome-extension://") && !pattern.startsWith("moz-extension://")) {
      continue;
    }
    const normalized = normalizeOriginPattern(pattern);
    if (origin === normalized || origin.startsWith(normalized)) {
      return true;
    }
  }
  return false;
}

async function resolveSourceExtensions(alert) {
  const extensionUrls =
    alert && alert.evidence && Array.isArray(alert.evidence.extensionUrls)
      ? alert.evidence.extensionUrls
      : [];
  if (!extensionUrls.length) return [];

  const { entries } = await getState();
  const extensions = Object.values(entries);
  const origins = extensionUrls
    .map((url) => normalizeInternalOrigin(url))
    .filter(Boolean);

  const matches = new Map();
  for (const extension of extensions) {
    for (const origin of origins) {
      if (matchInternalOrigin(extension, origin)) {
        matches.set(extension.id, {
          id: extension.id,
          name: extension.name,
          version: extension.version,
          installType: extension.installType,
          matchedOrigin: origin
        });
      }
    }
  }

  return Array.from(matches.values());
}

function mergeAlerts(existing, incoming) {
  const merged = normalizeAlert(incoming);
  const prev = normalizeAlert(existing);
  const level = levelRank(merged.level) > levelRank(prev.level) ? merged.level : prev.level;

  const reasons = Array.from(new Set([...(prev.reasons || []), ...(merged.reasons || [])])).slice(0, 6);
  const extensionUrls = Array.from(
    new Set([...(prev.evidence.extensionUrls || []), ...(merged.evidence.extensionUrls || [])])
  ).slice(0, 3);

  return {
    ...prev,
    ...merged,
    level,
    reasons,
    counts: {
      added: (prev.counts?.added || 0) + (merged.counts?.added || 0),
      removed: (prev.counts?.removed || 0) + (merged.counts?.removed || 0),
      attributes: (prev.counts?.attributes || 0) + (merged.counts?.attributes || 0),
      text: (prev.counts?.text || 0) + (merged.counts?.text || 0)
    },
    topTags: merged.topTags.length ? merged.topTags : prev.topTags,
    evidence: {
      ...prev.evidence,
      ...merged.evidence,
      extensionUrls
    },
    diff: mergeDiff(prev.diff, merged.diff),
    security: mergeSecurity(prev.security, merged.security),
    sourceExtensions: Array.from(
      new Map(
        [...(prev.sourceExtensions || []), ...(merged.sourceExtensions || [])].map((entry) => [
          entry.id,
          entry
        ])
      ).values()
    )
  };
}

async function addAlert(payload) {
  const alerts = await getAlerts();
  const incoming = normalizeAlert(payload);
  incoming.sourceExtensions = await resolveSourceExtensions(incoming);
  const now = incoming.timestamp || Date.now();

  const matchIndex = alerts.findIndex(
    (alert) => alert.url === incoming.url && now - alert.timestamp < 30000
  );

  if (matchIndex >= 0) {
    const merged = mergeAlerts(alerts[matchIndex], incoming);
    alerts.splice(matchIndex, 1);
    alerts.unshift(merged);
  } else {
    alerts.unshift(incoming);
  }

  if (alerts.length > MAX_ALERTS) {
    alerts.length = MAX_ALERTS;
  }

  await setAlerts(alerts);
  return { ok: true };
}

async function hydrateCounts() {
  const result = await storageGet([STORAGE_KEY, ALERTS_KEY]);
  const entries = result[STORAGE_KEY] || {};
  const alerts = result[ALERTS_KEY] || [];
  newCountCache = countNew(entries);
  alertCountCache = alerts.length;
  updateBadge();
}

function getPermissionWarnings(id) {
  return new Promise((resolve) => {
    if (!chrome.management.getPermissionWarningsById) {
      resolve([]);
      return;
    }
    chrome.management.getPermissionWarningsById(id, (warnings) => {
      resolve(Array.isArray(warnings) ? warnings : []);
    });
  });
}

function getAllExtensions() {
  return new Promise((resolve) => {
    chrome.management.getAll((result) => resolve(result || []));
  });
}

async function syncInventory() {
  const all = await getAllExtensions();
  const { entries: stored, initialized } = await getState();
  const next = {};

  for (const info of all) {
    if (info.type !== "extension") continue;
    if (info.id === chrome.runtime.id) continue;

    const warnings = await getPermissionWarnings(info.id);
    const prev = stored[info.id];
    const isNew = prev ? prev.isNew : initialized;
    next[info.id] = normalizeExtensionInfo(info, isNew, warnings);
  }

  await setState(next, true);
  return next;
}

async function upsertExtension(info, isNew = true) {
  if (info.type !== "extension") return;
  if (info.id === chrome.runtime.id) return;

  const warnings = await getPermissionWarnings(info.id);
  const { entries: stored } = await getState();
  const prev = stored[info.id];
  const keepNew = prev ? prev.isNew : isNew;
  stored[info.id] = normalizeExtensionInfo(info, keepNew, warnings);
  await setState(stored, true);
}

async function removeExtension(id) {
  const { entries: stored, initialized } = await getState();
  if (stored[id]) {
    delete stored[id];
    await setState(stored, initialized);
  }
}

chrome.management.onInstalled.addListener((info) => {
  upsertExtension(info, true).catch(() => {});
});

chrome.management.onEnabled.addListener((info) => {
  upsertExtension(info, false).catch(() => {});
});

chrome.management.onDisabled.addListener((info) => {
  upsertExtension(info, false).catch(() => {});
});

chrome.management.onUninstalled.addListener((id) => {
  removeExtension(id).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message && message.type === "getList") {
    (async () => {
      if (message.sync) {
        await syncInventory();
      }
      const { entries } = await getState();
      const list = Object.values(entries).sort((a, b) => a.name.localeCompare(b.name));
      sendResponse({ extensions: list, newCount: countNew(entries) });
    })().catch(() => sendResponse({ extensions: [], newCount: 0 }));
    return true;
  }

  if (message && message.type === "clearNew") {
    (async () => {
      const { entries } = await getState();
      const next = {};
      for (const [id, info] of Object.entries(entries)) {
        next[id] = { ...info, isNew: false };
      }
      await setState(next, true);
      sendResponse({ ok: true });
    })().catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message && message.type === "pageMutation") {
    addAlert(message.payload || {}).then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message && message.type === "getAlerts") {
    getAlerts().then((alerts) => sendResponse({ alerts })).catch(() => sendResponse({ alerts: [] }));
    return true;
  }

  if (message && message.type === "setAlerts") {
    const next = Array.isArray(message.alerts) ? message.alerts : [];
    setAlerts(next).then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message && message.type === "clearAlerts") {
    setAlerts([]).then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
    return true;
  }

  return false;
});

syncInventory()
  .then(() => hydrateCounts())
  .catch(() => {});
