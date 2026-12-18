(function () {
  "use strict";

  const {
    getTodayDateString,
    normalizeText,
    extractRootDomain,
    uniqueStringList,
    normalizeRecord,
    loadAllRecords,
    saveAllRecords: persistAllRecords,
    clearElement,
    createButton
  } = window.PWGShared;

  const searchInput = document.getElementById("pwg-search-input");
  const siteListEl = document.getElementById("pwg-site-list");
  const statusBannerEl = document.getElementById("pwg-status-banner");
  const exportBtn = document.getElementById("pwg-export-btn");
  const importBtn = document.getElementById("pwg-import-btn");
  const importFileInput = document.getElementById("pwg-import-file");

  let allRecordsCache = {};

  function showStatus(message, isError) {
    statusBannerEl.textContent = message;
    statusBannerEl.hidden = false;
    statusBannerEl.classList.toggle("pwg-ext-status-error", Boolean(isError));
  }

  function clearStatus() {
    statusBannerEl.hidden = true;
    statusBannerEl.textContent = "";
    statusBannerEl.classList.remove("pwg-ext-status-error");
  }

  async function saveAllRecords(records) {
    await persistAllRecords(records);
    allRecordsCache = records;
  }

  async function updateRecord(domain, updater) {
    const current = normalizeRecord(domain, allRecordsCache[domain]);
    const next = updater(current);
    await saveAllRecords({ ...allRecordsCache, [domain]: next });
    renderSiteList();
  }

  function mountInlineEditRow(container, { initialValue, placeholder, saveLabel, onSave }) {
    clearElement(container);
    const row = document.createElement("div");
    row.className = "pwg-ext-edit-row";

    const input = document.createElement("input");
    input.type = "text";
    input.className = "pwg-ext-input";
    if (initialValue) {
      input.value = initialValue;
    }
    if (placeholder) {
      input.placeholder = placeholder;
    }

    const saveBtn = createButton({
      className: "pwg-ext-btn pwg-ext-btn-primary",
      text: saveLabel,
      onClick: () => {
        const nextText = normalizeText(input.value);
        if (nextText) {
          onSave(nextText);
        }
      }
    });

    const cancelBtn = createButton({
      className: "pwg-ext-btn pwg-ext-btn-secondary",
      text: "취소",
      onClick: renderSiteList
    });

    row.appendChild(input);
    row.appendChild(saveBtn);
    row.appendChild(cancelBtn);
    container.appendChild(row);
    input.focus();
  }

  function buildCardHeader(record) {
    const header = document.createElement("div");
    header.className = "pwg-ext-card-header";

    const domainInfo = document.createElement("div");
    domainInfo.className = "pwg-ext-domain-info";

    const domainName = document.createElement("span");
    domainName.className = "pwg-ext-domain-name";
    domainName.textContent = record.domain;

    const dateBadge = document.createElement("span");
    dateBadge.className = "pwg-ext-date";
    dateBadge.textContent = record.updatedAt || "-";

    domainInfo.appendChild(domainName);
    domainInfo.appendChild(dateBadge);

    const deleteSiteBtn = createButton({
      className: "pwg-ext-btn pwg-ext-btn-danger",
      text: "삭제",
      onClick: async () => {
        const next = { ...allRecordsCache };
        delete next[record.domain];
        await saveAllRecords(next);
        showStatus(`${record.domain} 기록을 삭제했습니다.`, false);
        renderSiteList();
      }
    });

    header.appendChild(domainInfo);
    header.appendChild(deleteSiteBtn);
    return header;
  }

  function buildRuleList(record) {
    const ruleList = document.createElement("ul");
    ruleList.className = "pwg-ext-rule-list";

    record.rules.forEach((rule, index) => {
      const li = document.createElement("li");
      li.className = "pwg-ext-rule-item";

      const ruleSpan = document.createElement("span");
      ruleSpan.className = "pwg-ext-rule-text";
      ruleSpan.textContent = rule;

      const btns = document.createElement("div");
      btns.className = "pwg-ext-inline-btns";

      const editBtn = createButton({
        className: "pwg-ext-icon-btn",
        ariaLabel: "규칙 수정",
        text: "✎",
        onClick: () => {
          mountInlineEditRow(li, {
            initialValue: rule,
            saveLabel: "저장",
            onSave: (nextText) =>
              updateRecord(record.domain, (current) => ({
                ...current,
                rules: uniqueStringList(current.rules.map((r, i) => (i === index ? nextText : r))),
                deletedRules: current.deletedRules.filter((r) => r !== nextText),
                updatedAt: getTodayDateString()
              }))
          });
        }
      });

      const delBtn = createButton({
        className: "pwg-ext-icon-btn pwg-ext-icon-btn-del",
        ariaLabel: "규칙 삭제",
        text: "×",
        onClick: () =>
          updateRecord(record.domain, (current) => ({
            ...current,
            rules: current.rules.filter((r) => r !== rule),
            deletedRules: uniqueStringList([...current.deletedRules, rule])
          }))
      });

      btns.appendChild(editBtn);
      btns.appendChild(delBtn);
      li.appendChild(ruleSpan);
      li.appendChild(btns);
      ruleList.appendChild(li);
    });

    return ruleList;
  }

  function buildAddRuleRow(record) {
    const addRow = document.createElement("div");
    addRow.className = "pwg-ext-add-row";

    const addToggleBtn = createButton({
      className: "pwg-ext-link-btn",
      text: "+ 규칙 추가",
      onClick: () => {
        mountInlineEditRow(addRow, {
          placeholder: "새 규칙 입력",
          saveLabel: "추가",
          onSave: (nextText) =>
            updateRecord(record.domain, (current) => ({
              ...current,
              rules: uniqueStringList([...current.rules, nextText]),
              deletedRules: current.deletedRules.filter((r) => r !== nextText),
              updatedAt: getTodayDateString()
            }))
        });
      }
    });

    addRow.appendChild(addToggleBtn);
    return addRow;
  }

  function buildAliasSection(record) {
    const aliasSection = document.createElement("div");
    aliasSection.className = "pwg-ext-alias-section";

    const aliasLabel = document.createElement("div");
    aliasLabel.className = "pwg-ext-alias-label";
    aliasLabel.textContent = "연결된 별칭(Alias) 도메인";
    aliasSection.appendChild(aliasLabel);

    if (record.aliases.length > 0) {
      const chips = document.createElement("div");
      chips.className = "pwg-ext-alias-chips";

      record.aliases.forEach((alias) => {
        const chip = document.createElement("span");
        chip.className = "pwg-ext-chip";

        const chipText = document.createElement("span");
        chipText.textContent = alias;

        const removeChipBtn = createButton({
          className: "pwg-ext-chip-remove",
          ariaLabel: `${alias} 별칭 제거`,
          text: "×",
          onClick: () =>
            updateRecord(record.domain, (current) => ({
              ...current,
              aliases: current.aliases.filter((a) => a !== alias)
            }))
        });

        chip.appendChild(chipText);
        chip.appendChild(removeChipBtn);
        chips.appendChild(chip);
      });

      aliasSection.appendChild(chips);
    }

    const aliasForm = document.createElement("div");
    aliasForm.className = "pwg-ext-alias-form";

    const aliasInput = document.createElement("input");
    aliasInput.type = "text";
    aliasInput.className = "pwg-ext-input";
    aliasInput.placeholder = "예: auth.example.com";

    const aliasAddBtn = createButton({
      className: "pwg-ext-btn pwg-ext-btn-secondary",
      text: "별칭 추가",
      onClick: async () => {
        const normalizedAlias = extractRootDomain(aliasInput.value);
        if (!normalizedAlias || normalizedAlias === record.domain) {
          showStatus("유효한 별칭 도메인을 입력해 주세요.", true);
          return;
        }
        clearStatus();
        await updateRecord(record.domain, (current) => ({
          ...current,
          aliases: Array.from(new Set([...current.aliases, normalizedAlias]))
        }));
      }
    });

    aliasForm.appendChild(aliasInput);
    aliasForm.appendChild(aliasAddBtn);
    aliasSection.appendChild(aliasForm);
    return aliasSection;
  }

  function buildSiteCard(record) {
    const card = document.createElement("section");
    card.className = "pwg-ext-card";
    card.appendChild(buildCardHeader(record));
    card.appendChild(buildRuleList(record));
    card.appendChild(buildAddRuleRow(record));
    card.appendChild(buildAliasSection(record));
    return card;
  }

  function renderSiteList() {
    clearElement(siteListEl);
    const query = normalizeText(searchInput.value).toLowerCase();

    const records = Object.entries(allRecordsCache)
      .map(([domain, rec]) => normalizeRecord(domain, rec))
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
      empty.className = "pwg-ext-empty";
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
    link.download = `pwg-backup-${getTodayDateString()}.json`;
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
          showStatus("올바른 PWG 백업 JSON 형식이 아닙니다.", true);
          return;
        }

        const current = await loadAllRecords();
        const merged = { ...current };
        let importedCount = 0;

        Object.entries(rawRecords).forEach(([domainKey, rawRecord]) => {
          const cleanDomain = extractRootDomain(domainKey);
          const sanitized = normalizeRecord(cleanDomain, rawRecord);
          if (cleanDomain && (sanitized.rules.length > 0 || sanitized.aliases.length > 0)) {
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
