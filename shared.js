(function (global) {
  "use strict";

  const STORAGE_KEY = "pwrh_records";

  const SECOND_LEVEL_TLDS = new Set([
    "co.kr",
    "go.kr",
    "ac.kr",
    "or.kr",
    "ne.kr",
    "re.kr",
    "pe.kr",
    "mil.kr",
    "co.uk",
    "org.uk",
    "ac.uk",
    "gov.uk",
    "co.jp",
    "ne.jp",
    "or.jp",
    "ac.jp",
    "com.au",
    "net.au",
    "org.au",
    "com.cn",
    "net.cn",
    "org.cn",
    "com.tw",
    "com.br"
  ]);

  function getTodayDateString() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function normalizeText(text) {
    return String(text || "").replace(/\s+/g, " ").trim();
  }

  function extractRootDomain(rawHost) {
    if (!rawHost) {
      return "";
    }
    let clean = String(rawHost).toLowerCase().trim();
    clean = clean.replace(/^https?:\/\//, "").split("/")[0].split(":")[0].replace(/\.$/, "");
    if (!clean) {
      return "";
    }
    if (clean === "localhost" || /^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) {
      return clean;
    }

    const parts = clean.split(".").filter(Boolean);
    if (parts.length <= 2) {
      return clean;
    }

    const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
    if (SECOND_LEVEL_TLDS.has(lastTwo) && parts.length >= 3) {
      return parts.slice(-3).join(".");
    }
    return parts.slice(-2).join(".");
  }

  function uniqueStringList(list) {
    if (!Array.isArray(list)) {
      return [];
    }
    return Array.from(
      new Set(
        list
          .filter((item) => typeof item === "string")
          .map(normalizeText)
          .filter(Boolean)
      )
    );
  }

  function createEmptyRecord(domain) {
    return {
      domain,
      rules: [],
      pendingRules: [],
      deletedRules: [],
      updatedAt: "",
      popupPosition: null,
      aliases: []
    };
  }

  function normalizeRecord(domain, raw) {
    const base = createEmptyRecord(domain);
    if (!domain || !raw || typeof raw !== "object") {
      return base;
    }
    return {
      domain,
      rules: uniqueStringList(raw.rules),
      pendingRules: uniqueStringList(raw.pendingRules),
      deletedRules: uniqueStringList(raw.deletedRules),
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt.slice(0, 20) : "",
      popupPosition:
        raw.popupPosition &&
        typeof raw.popupPosition.left === "number" &&
        typeof raw.popupPosition.top === "number"
          ? { left: Math.round(raw.popupPosition.left), top: Math.round(raw.popupPosition.top) }
          : null,
      aliases: Array.isArray(raw.aliases)
        ? Array.from(
            new Set(
              raw.aliases
                .filter((a) => typeof a === "string")
                .map(extractRootDomain)
                .filter((a) => a && a !== domain)
            )
          )
        : []
    };
  }

  function loadAllRecords() {
    return new Promise((resolve) => {
      if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
        resolve({});
        return;
      }
      chrome.storage.local.get([STORAGE_KEY], (result) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve({});
          return;
        }
        resolve((result && result[STORAGE_KEY]) || {});
      });
    });
  }

  function saveAllRecords(records) {
    return new Promise((resolve) => {
      if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
        resolve(records);
        return;
      }
      chrome.storage.local.set({ [STORAGE_KEY]: records }, () => {
        resolve(records);
      });
    });
  }

  function clearElement(el) {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function createButton({ className, text, ariaLabel, onClick }) {
    const btn = document.createElement("button");
    btn.type = "button";
    if (className) {
      btn.className = className;
    }
    if (ariaLabel) {
      btn.setAttribute("aria-label", ariaLabel);
    }
    btn.textContent = text;
    if (onClick) {
      btn.addEventListener("click", onClick);
    }
    return btn;
  }

  global.PWGShared = Object.freeze({
    STORAGE_KEY,
    getTodayDateString,
    normalizeText,
    extractRootDomain,
    uniqueStringList,
    createEmptyRecord,
    normalizeRecord,
    loadAllRecords,
    saveAllRecords,
    clearElement,
    createButton
  });
})(typeof globalThis !== "undefined" ? globalThis : window);
