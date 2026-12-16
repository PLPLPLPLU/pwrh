(function () {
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

  const searchInput = document.getElementById("pwrh-search-input");
  const siteListEl = document.getElementById("pwrh-site-list");
  const statusBannerEl = document.getElementById("pwrh-status-banner");
  const exportBtn = document.getElementById("pwrh-export-btn");
  const importBtn = document.getElementById("pwrh-import-btn");
  const importFileInput = document.getElementById("pwrh-import-file");

  let allRecordsCache = {};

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

  function sanitizeRecord(domain, raw) {
    if (!domain || !raw || typeof raw !== "object") {
      return null;
    }
    const rules = Array.isArray(raw.rules)
      ? Array.from(new Set(raw.rules.filter((r) => typeof r === "string").map(normalizeText).filter(Boolean)))
      : [];
    const pendingRules = Array.isArray(raw.pendingRules)
      ? Array.from(new Set(raw.pendingRules.filter((r) => typeof r === "string").map(normalizeText).filter(Boolean)))
      : [];
    const deletedRules = Array.isArray(raw.deletedRules)
      ? Array.from(new Set(raw.deletedRules.filter((r) => typeof r === "string").map(normalizeText).filter(Boolean)))
      : [];
    const aliases = Array.isArray(raw.aliases)
      ? Array.from(
          new Set(
            raw.aliases
              .filter((a) => typeof a === "string")
              .map(extractRootDomain)
              .filter((a) => a && a !== domain)
          )
        )
      : [];
    const updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt.slice(0, 20) : "";
    const popupPosition =
      raw.popupPosition &&
      typeof raw.popupPosition.left === "number" &&
      typeof raw.popupPosition.top === "number"
        ? { left: Math.round(raw.popupPosition.left), top: Math.round(raw.popupPosition.top) }
        : null;

    return {
      domain,
      rules,
      pendingRules,
      deletedRules,
      updatedAt,
      popupPosition,
      aliases
    };
  }

  function showStatus(message, isError) {
    statusBannerEl.textContent = message;
    statusBannerEl.hidden = false;
    statusBannerEl.classList.toggle("pwrh-ext-status-error", Boolean(isError));
  }

  function clearStatus() {
    statusBannerEl.hidden = true;
    statusBannerEl.textContent = "";
    statusBannerEl.classList.remove("pwrh-ext-status-error");
  }

  function clearElement(el) {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function loadAllRecords() {
    return new Promise((resolve) => {
      chrome.storage.local.get([STORAGE_KEY], (result) => {
        resolve((result && result[STORAGE_KEY]) || {});
      });
    });
  }

  function saveAllRecords(records) {
    return new Promise((resolve) => {
      chrome.storage.local.set({ [STORAGE_KEY]: records }, () => {
        allRecordsCache = records;
        resolve();
      });
    });
  }

  function renderSiteList() {
    clearElement(siteListEl);
    const query = normalizeText(searchInput.value).toLowerCase();

    const records = Object.entries(allRecordsCache)
      .map(([domain, rec]) => sanitizeRecord(domain, rec))
      .filter((rec) => rec && (rec.rules.length > 0 || rec.aliases.length > 0));

    const filtered = records
      .filter((rec) => {
        if (!query) {
          return true;
        }
        const matchDomain = rec.domain.toLowerCase().includes(query);
        const matchAlias = rec.aliases.some((a) => a.toLowerCase().includes(query));
        const matchRule = rec.rules.some((r) => r.toLowerCase().includes(query));
        return matchDomain || matchAlias || matchRule;
      })
      .sort((a, b) => {
        if (b.updatedAt !== a.updatedAt) {
          return b.updatedAt.localeCompare(a.updatedAt);
        }
        return a.domain.localeCompare(b.domain);
      });

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "pwrh-ext-empty";
      empty.textContent = query
        ? "검색 결과와 일치하는 저장된 규칙이 없습니다."
        : "아직 저장된 비밀번호 규칙이 없습니다.";
      siteListEl.appendChild(empty);
      return;
    }

    filtered.forEach((record) => {
      siteListEl.appendChild(buildSiteCard(record));
    });
  }

  function buildSiteCard(record) {
    const card = document.createElement("section");
    card.className = "pwrh-ext-card";

    const header = document.createElement("div");
    header.className = "pwrh-ext-card-header";

    const domainInfo = document.createElement("div");
    domainInfo.className = "pwrh-ext-domain-info";

    const domainName = document.createElement("span");
    domainName.className = "pwrh-ext-domain-name";
    domainName.textContent = record.domain;

    const dateBadge = document.createElement("span");
    dateBadge.className = "pwrh-ext-date";
    dateBadge.textContent = record.updatedAt || "-";

    domainInfo.appendChild(domainName);
    domainInfo.appendChild(dateBadge);

    const deleteSiteBtn = document.createElement("button");
    deleteSiteBtn.type = "button";
    deleteSiteBtn.className = "pwrh-ext-btn pwrh-ext-btn-danger";
    deleteSiteBtn.textContent = "삭제";
    deleteSiteBtn.addEventListener("click", async () => {
      const next = { ...allRecordsCache };
      delete next[record.domain];
      await saveAllRecords(next);
      showStatus(`${record.domain} 기록을 삭제했습니다.`, false);
      renderSiteList();
    });

    header.appendChild(domainInfo);
    header.appendChild(deleteSiteBtn);
    card.appendChild(header);

    const ruleList = document.createElement("ul");
    ruleList.className = "pwrh-ext-rule-list";

    record.rules.forEach((rule, index) => {
      const li = document.createElement("li");
      li.className = "pwrh-ext-rule-item";

      const ruleSpan = document.createElement("span");
      ruleSpan.className = "pwrh-ext-rule-text";
      ruleSpan.textContent = rule;

      const btns = document.createElement("div");
      btns.className = "pwrh-ext-inline-btns";

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "pwrh-ext-icon-btn";
      editBtn.setAttribute("aria-label", "규칙 수정");
      editBtn.textContent = "✎";

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "pwrh-ext-icon-btn pwrh-ext-icon-btn-del";
      delBtn.setAttribute("aria-label", "규칙 삭제");
      delBtn.textContent = "×";

      editBtn.addEventListener("click", () => {
        clearElement(li);
        const editRow = document.createElement("div");
        editRow.className = "pwrh-ext-edit-row";

        const input = document.createElement("input");
        input.type = "text";
        input.className = "pwrh-ext-input";
        input.value = rule;

        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "pwrh-ext-btn pwrh-ext-btn-primary";
        saveBtn.textContent = "저장";

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "pwrh-ext-btn pwrh-ext-btn-secondary";
        cancelBtn.textContent = "취소";

        saveBtn.addEventListener("click", async () => {
          const nextText = normalizeText(input.value);
          if (!nextText) {
            return;
          }
          const nextRules = record.rules.map((r, i) => (i === index ? nextText : r));
          const updated = {
            ...record,
            rules: Array.from(new Set(nextRules)),
            deletedRules: record.deletedRules.filter((r) => r !== nextText),
            updatedAt: getTodayDateString()
          };
          await saveAllRecords({ ...allRecordsCache, [record.domain]: updated });
          renderSiteList();
        });

        cancelBtn.addEventListener("click", renderSiteList);

        editRow.appendChild(input);
        editRow.appendChild(saveBtn);
        editRow.appendChild(cancelBtn);
        li.appendChild(editRow);
        input.focus();
      });

      delBtn.addEventListener("click", async () => {
        const nextRules = record.rules.filter((r) => r !== rule);
        const updated = {
          ...record,
          rules: nextRules,
          deletedRules: Array.from(new Set([...record.deletedRules, rule]))
        };
        await saveAllRecords({ ...allRecordsCache, [record.domain]: updated });
        renderSiteList();
      });

      btns.appendChild(editBtn);
      btns.appendChild(delBtn);
      li.appendChild(ruleSpan);
      li.appendChild(btns);
      ruleList.appendChild(li);
    });

    card.appendChild(ruleList);

    const addRow = document.createElement("div");
    addRow.className = "pwrh-ext-add-row";

    const addToggleBtn = document.createElement("button");
    addToggleBtn.type = "button";
    addToggleBtn.className = "pwrh-ext-link-btn";
    addToggleBtn.textContent = "+ 규칙 추가";

    addToggleBtn.addEventListener("click", () => {
      clearElement(addRow);
      const input = document.createElement("input");
      input.type = "text";
      input.className = "pwrh-ext-input";
      input.placeholder = "새 규칙 입력";

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "pwrh-ext-btn pwrh-ext-btn-primary";
      saveBtn.textContent = "추가";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "pwrh-ext-btn pwrh-ext-btn-secondary";
      cancelBtn.textContent = "취소";

      saveBtn.addEventListener("click", async () => {
        const nextText = normalizeText(input.value);
        if (!nextText) {
          return;
        }
        const updated = {
          ...record,
          rules: Array.from(new Set([...record.rules, nextText])),
          deletedRules: record.deletedRules.filter((r) => r !== nextText),
          updatedAt: getTodayDateString()
        };
        await saveAllRecords({ ...allRecordsCache, [record.domain]: updated });
        renderSiteList();
      });

      cancelBtn.addEventListener("click", renderSiteList);

      addRow.appendChild(input);
      addRow.appendChild(saveBtn);
      addRow.appendChild(cancelBtn);
      input.focus();
    });

    addRow.appendChild(addToggleBtn);
    card.appendChild(addRow);

    const aliasSection = document.createElement("div");
    aliasSection.className = "pwrh-ext-alias-section";

    const aliasLabel = document.createElement("div");
    aliasLabel.className = "pwrh-ext-alias-label";
    aliasLabel.textContent = "연결된 별칭(Alias) 도메인";
    aliasSection.appendChild(aliasLabel);

    if (record.aliases.length > 0) {
      const chips = document.createElement("div");
      chips.className = "pwrh-ext-alias-chips";

      record.aliases.forEach((alias) => {
        const chip = document.createElement("span");
        chip.className = "pwrh-ext-chip";

        const chipText = document.createElement("span");
        chipText.textContent = alias;

        const removeChipBtn = document.createElement("button");
        removeChipBtn.type = "button";
        removeChipBtn.className = "pwrh-ext-chip-remove";
        removeChipBtn.setAttribute("aria-label", `${alias} 별칭 제거`);
        removeChipBtn.textContent = "×";
        removeChipBtn.addEventListener("click", async () => {
          const updated = {
            ...record,
            aliases: record.aliases.filter((a) => a !== alias)
          };
          await saveAllRecords({ ...allRecordsCache, [record.domain]: updated });
          renderSiteList();
        });

        chip.appendChild(chipText);
        chip.appendChild(removeChipBtn);
        chips.appendChild(chip);
      });

      aliasSection.appendChild(chips);
    }

    const aliasForm = document.createElement("div");
    aliasForm.className = "pwrh-ext-alias-form";

    const aliasInput = document.createElement("input");
    aliasInput.type = "text";
    aliasInput.className = "pwrh-ext-input";
    aliasInput.placeholder = "예: auth.example.com";

    const aliasAddBtn = document.createElement("button");
    aliasAddBtn.type = "button";
    aliasAddBtn.className = "pwrh-ext-btn pwrh-ext-btn-secondary";
    aliasAddBtn.textContent = "별칭 추가";
    aliasAddBtn.addEventListener("click", async () => {
      const normalizedAlias = extractRootDomain(aliasInput.value);
      if (!normalizedAlias || normalizedAlias === record.domain) {
        showStatus("유효한 별칭 도메인을 입력해 주세요.", true);
        return;
      }
      const updated = {
        ...record,
        aliases: Array.from(new Set([...record.aliases, normalizedAlias]))
      };
      await saveAllRecords({ ...allRecordsCache, [record.domain]: updated });
      clearStatus();
      renderSiteList();
    });

    aliasForm.appendChild(aliasInput);
    aliasForm.appendChild(aliasAddBtn);
    aliasSection.appendChild(aliasForm);

    card.appendChild(aliasSection);
    return card;
  }

  exportBtn.addEventListener("click", async () => {
    const records = await loadAllRecords();
    const payload = {
      version: 1,
      exportedAt: getTodayDateString(),
      records
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `pwrh-backup-${getTodayDateString()}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    showStatus("JSON 백업 파일을 내보냈습니다.", false);
  });

  importBtn.addEventListener("click", () => {
    importFileInput.value = "";
    importFileInput.click();
  });

  importFileInput.addEventListener("change", () => {
    const file = importFileInput.files && importFileInput.files[0];
    if (!file) {
      return;
    }

    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result || ""));
        const rawRecords = parsed && typeof parsed.records === "object" ? parsed.records : parsed;
        if (!rawRecords || typeof rawRecords !== "object" || Array.isArray(rawRecords)) {
          showStatus("올바른 PWRH 백업 JSON 형식이 아닙니다.", true);
          return;
        }

        const current = await loadAllRecords();
        const merged = { ...current };
        let importedCount = 0;

        Object.entries(rawRecords).forEach(([domainKey, rawRecord]) => {
          const cleanDomain = extractRootDomain(domainKey);
          const sanitized = sanitizeRecord(cleanDomain, rawRecord);
          if (sanitized && (sanitized.rules.length > 0 || sanitized.aliases.length > 0)) {
            merged[cleanDomain] = sanitized;
            importedCount += 1;
          }
        });

        await saveAllRecords(merged);
        renderSiteList();
        showStatus(`${importedCount}개 도메인 규칙을 가져왔습니다.`, false);
      } catch (_) {
        showStatus("JSON 파일을 읽는 중 오류가 발생했습니다.", true);
      }
    };
    reader.readAsText(file);
  });

  searchInput.addEventListener("input", renderSiteList);

  loadAllRecords().then((records) => {
    allRecordsCache = records;
    renderSiteList();
  });
})();
