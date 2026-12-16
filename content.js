(function () {
  "use strict";

  if (window.__PWRH_INITIALIZED__) {
    return;
  }
  window.__PWRH_INITIALIZED__ = true;

  const STORAGE_KEY = "pwrh_records";
  const POPUP_ID = "pwrh-floating-popup";
  const VIEWPORT_MARGIN = 8;

  const RULE_KEYWORDS = [
    "자 이상",
    "자 이하",
    "조합",
    "특수문자",
    "영문",
    "숫자",
    "연속",
    "동일",
    "불가",
    "필수"
  ];

  const CHANGE_CONTEXT_URL_KEYWORDS = [
    "signup",
    "sign-up",
    "register",
    "join",
    "reset",
    "change-password",
    "password-change",
    "update-password",
    "find-pw",
    "forgot"
  ];

  const CHANGE_CONTEXT_TEXT_KEYWORDS = [
    "회원가입",
    "가입하기",
    "비밀번호 변경",
    "비밀번호 재설정",
    "새 비밀번호",
    "비밀번호 찾기",
    "sign up",
    "create account",
    "reset password",
    "change password",
    "new password"
  ];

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

  const notifiedPendingDomainsInMemory = new Set();
  let popupEl = null;
  let hasUserDragged = false;

  function getTodayDateString() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function extractRootDomain(hostname) {
    if (!hostname) {
      return "";
    }
    const clean = hostname.toLowerCase().trim().replace(/\.$/, "");
    if (clean === "localhost" || /^\d{1,3}(\.\d{1,3}){3}$/.test(clean) || clean.includes(":")) {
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
    if (!raw || typeof raw !== "object") {
      return base;
    }
    return {
      domain,
      rules: Array.isArray(raw.rules) ? Array.from(new Set(raw.rules)) : [],
      pendingRules: Array.isArray(raw.pendingRules) ? Array.from(new Set(raw.pendingRules)) : [],
      deletedRules: Array.isArray(raw.deletedRules) ? Array.from(new Set(raw.deletedRules)) : [],
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
      popupPosition:
        raw.popupPosition &&
        typeof raw.popupPosition.left === "number" &&
        typeof raw.popupPosition.top === "number"
          ? { left: raw.popupPosition.left, top: raw.popupPosition.top }
          : null,
      aliases: Array.isArray(raw.aliases) ? raw.aliases : []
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

  function resolveCanonicalDomain(allRecords, domain) {
    if (allRecords && allRecords[domain]) {
      return domain;
    }
    if (allRecords && typeof allRecords === "object") {
      for (const [key, rec] of Object.entries(allRecords)) {
        if (rec && Array.isArray(rec.aliases) && rec.aliases.includes(domain)) {
          return key;
        }
      }
    }
    return domain;
  }

  function writeDomainRecord(domain, nextRecord) {
    return new Promise((resolve) => {
      if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
        resolve(nextRecord);
        return;
      }
      loadAllRecords().then((records) => {
        records[domain] = nextRecord;
        chrome.storage.local.set({ [STORAGE_KEY]: records }, () => {
          resolve(nextRecord);
        });
      });
    });
  }

  function saveDomainRules(domain, rules) {
    return loadAllRecords().then((records) => {
      const existing = normalizeRecord(domain, records[domain]);
      const nextRecord = {
        ...existing,
        rules: Array.from(new Set(rules)),
        pendingRules: [],
        updatedAt: getTodayDateString()
      };
      return writeDomainRecord(domain, nextRecord);
    });
  }

  function savePopupPosition(domain, position) {
    if (!domain || !position) {
      return Promise.resolve(null);
    }
    return loadAllRecords().then((records) => {
      const existing = normalizeRecord(domain, records[domain]);
      const nextRecord = {
        ...existing,
        popupPosition: {
          left: Math.round(position.left),
          top: Math.round(position.top)
        }
      };
      return writeDomainRecord(domain, nextRecord);
    });
  }

  function areRuleSetsEqual(listA, listB) {
    const setA = new Set(listA);
    const setB = new Set(listB);
    if (setA.size !== setB.size) {
      return false;
    }
    for (const item of setA) {
      if (!setB.has(item)) {
        return false;
      }
    }
    return true;
  }

  function hasNotifiedPendingInSession(domain) {
    if (notifiedPendingDomainsInMemory.has(domain)) {
      return true;
    }
    try {
      return window.sessionStorage.getItem(`pwrh_pending_${domain}`) === "1";
    } catch (_) {
      return false;
    }
  }

  function markNotifiedPendingInSession(domain) {
    notifiedPendingDomainsInMemory.add(domain);
    try {
      window.sessionStorage.setItem(`pwrh_pending_${domain}`, "1");
    } catch (_) {
      // Ignore sessionStorage restrictions on third-party or sandboxed frames.
    }
  }

  function normalizeText(text) {
    return text.replace(/\s+/g, " ").trim();
  }

  function containsRuleKeyword(sentence) {
    return RULE_KEYWORDS.some((keyword) => sentence.includes(keyword));
  }

  function extractSentencesFromText(rawText) {
    if (!rawText) {
      return [];
    }
    const candidates = rawText
      .split(/[\n\r]+|(?<=[.!?])\s+|[·•]/)
      .map(normalizeText)
      .filter((segment) => segment.length >= 4 && segment.length <= 120);

    return candidates.filter(containsRuleKeyword);
  }

  function collectCandidateElements(input) {
    const elements = new Set();

    const describedBy = input.getAttribute("aria-describedby");
    if (describedBy) {
      describedBy
        .split(/\s+/)
        .map((id) => id.trim())
        .filter(Boolean)
        .forEach((id) => {
          const el = document.getElementById(id);
          if (el) {
            elements.add(el);
          }
        });
    }

    if (input.id) {
      const labels = document.querySelectorAll(`label[for="${CSS.escape(input.id)}"]`);
      labels.forEach((label) => elements.add(label));
    }

    const parentLabel = input.closest("label");
    if (parentLabel) {
      elements.add(parentLabel);
    }

    let container = input.parentElement;
    for (let depth = 0; depth < 3 && container && container !== document.body; depth += 1) {
      const textLen = (container.textContent || "").length;
      if (textLen > 1500) {
        break;
      }
      elements.add(container);
      const hintNodes = container.querySelectorAll(
        "p, span, div, li, small, label, [role='alert']"
      );
      hintNodes.forEach((node) => {
        if (!node.closest(`#${POPUP_ID}`)) {
          elements.add(node);
        }
      });
      container = container.parentElement;
    }

    return Array.from(elements).filter((el) => !el.closest(`#${POPUP_ID}`));
  }

  function extractPasswordRules(input) {
    const rules = [];
    const seen = new Set();

    function addRule(ruleText) {
      const normalized = normalizeText(ruleText);
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        rules.push(normalized);
      }
    }

    const minLengthAttr = input.getAttribute("minlength");
    if (minLengthAttr && /^\d+$/.test(minLengthAttr.trim())) {
      const minLen = Number.parseInt(minLengthAttr.trim(), 10);
      if (minLen > 0) {
        addRule(`${minLen}자 이상`);
      }
    }

    const maxLengthAttr = input.getAttribute("maxlength");
    if (maxLengthAttr && /^\d+$/.test(maxLengthAttr.trim())) {
      const maxLen = Number.parseInt(maxLengthAttr.trim(), 10);
      if (maxLen > 0 && maxLen < 1000) {
        addRule(`${maxLen}자 이하`);
      }
    }

    const passwordRulesAttr = input.getAttribute("passwordrules");
    if (passwordRulesAttr && passwordRulesAttr.trim()) {
      addRule(`비밀번호 규칙 속성: ${passwordRulesAttr.trim().slice(0, 120)}`);
    }

    const patternAttr = input.getAttribute("pattern");
    if (patternAttr && patternAttr.trim()) {
      addRule(`입력 형식 제한(pattern): ${patternAttr.trim().slice(0, 120)}`);
    }

    const candidateElements = collectCandidateElements(input);
    candidateElements.forEach((el) => {
      if (el.querySelector("input, textarea, select") && el.children.length > 3) {
        return;
      }
      const sentences = extractSentencesFromText(el.textContent || "");
      sentences.forEach(addRule);
    });

    return rules;
  }

  function isPasswordChangeOrSignupContext(input) {
    const autocomplete = (input.getAttribute("autocomplete") || "").toLowerCase();
    if (autocomplete === "new-password") {
      return true;
    }

    const form = input.closest("form");
    const passwordInputs = form
      ? form.querySelectorAll('input[type="password"]')
      : document.querySelectorAll('input[type="password"]');
    if (passwordInputs.length >= 2) {
      return true;
    }

    const urlLower = (window.location.pathname + window.location.search).toLowerCase();
    if (CHANGE_CONTEXT_URL_KEYWORDS.some((kw) => urlLower.includes(kw))) {
      return true;
    }

    const contextScope = form || input.parentElement;
    if (contextScope) {
      const headingAndButtons = contextScope.querySelectorAll(
        "h1, h2, h3, h4, button, input[type='submit'], [role='button']"
      );
      for (const el of headingAndButtons) {
        if (el.closest(`#${POPUP_ID}`)) {
          continue;
        }
        const labelText = normalizeText(el.textContent || el.getAttribute("value") || "").toLowerCase();
        if (CHANGE_CONTEXT_TEXT_KEYWORDS.some((kw) => labelText.includes(kw))) {
          return true;
        }
      }
    }

    return false;
  }

  function clampPosition(left, top, width, height) {
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
    const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);
    return {
      left: Math.min(Math.max(VIEWPORT_MARGIN, left), maxLeft),
      top: Math.min(Math.max(VIEWPORT_MARGIN, top), maxTop)
    };
  }

  function applyPopupPosition(input, savedPosition) {
    if (!popupEl || hasUserDragged) {
      return;
    }

    const popupRect = popupEl.getBoundingClientRect();
    const popupWidth = popupRect.width || 310;
    const popupHeight = popupRect.height || 180;

    if (
      savedPosition &&
      typeof savedPosition.left === "number" &&
      typeof savedPosition.top === "number"
    ) {
      const restored = clampPosition(
        savedPosition.left,
        savedPosition.top,
        popupWidth,
        popupHeight
      );
      popupEl.style.left = `${restored.left}px`;
      popupEl.style.top = `${restored.top}px`;
      return;
    }

    const inputRect = input.getBoundingClientRect();
    const preferredLeft = inputRect.left;
    let preferredTop = inputRect.bottom + 8;

    if (preferredTop + popupHeight > window.innerHeight - VIEWPORT_MARGIN) {
      preferredTop = inputRect.top - popupHeight - 8;
    }

    const clamped = clampPosition(preferredLeft, preferredTop, popupWidth, popupHeight);
    popupEl.style.left = `${clamped.left}px`;
    popupEl.style.top = `${clamped.top}px`;
  }

  function makeDraggable(headerEl, containerEl, domain) {
    let isDragging = false;
    let offsetX = 0;
    let offsetY = 0;

    function onMouseMove(event) {
      if (!isDragging) {
        return;
      }
      const rect = containerEl.getBoundingClientRect();
      const clamped = clampPosition(
        event.clientX - offsetX,
        event.clientY - offsetY,
        rect.width,
        rect.height
      );
      containerEl.style.left = `${clamped.left}px`;
      containerEl.style.top = `${clamped.top}px`;
    }

    function onMouseUp() {
      if (!isDragging) {
        return;
      }
      isDragging = false;
      headerEl.classList.remove("pwrh-dragging");
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);

      const rect = containerEl.getBoundingClientRect();
      savePopupPosition(domain, { left: rect.left, top: rect.top });
    }

    headerEl.addEventListener("mousedown", (event) => {
      if (event.button !== 0 || event.target.closest(".pwrh-close-btn")) {
        return;
      }
      event.preventDefault();
      isDragging = true;
      hasUserDragged = true;
      const rect = containerEl.getBoundingClientRect();
      offsetX = event.clientX - rect.left;
      offsetY = event.clientY - rect.top;
      headerEl.classList.add("pwrh-dragging");
      document.addEventListener("mousemove", onMouseMove);
      document.addEventListener("mouseup", onMouseUp);
    });
  }

  function removePopup() {
    if (popupEl && popupEl.parentNode) {
      popupEl.parentNode.removeChild(popupEl);
    }
    popupEl = null;
    hasUserDragged = false;
  }

  function createPopupShell(domain) {
    removePopup();

    const container = document.createElement("div");
    container.id = POPUP_ID;
    container.className = "pwrh-popup";
    container.setAttribute("role", "dialog");
    container.setAttribute("aria-label", "비밀번호 생성 규칙 도우미");

    const header = document.createElement("div");
    header.className = "pwrh-header";

    const titleWrap = document.createElement("div");
    titleWrap.className = "pwrh-title-wrap";

    const title = document.createElement("span");
    title.className = "pwrh-title";
    title.textContent = "PWRH";

    const domainBadge = document.createElement("span");
    domainBadge.className = "pwrh-domain";
    domainBadge.textContent = domain;

    titleWrap.appendChild(title);
    titleWrap.appendChild(domainBadge);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "pwrh-close-btn";
    closeBtn.setAttribute("aria-label", "닫기");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", removePopup);

    header.appendChild(titleWrap);
    header.appendChild(closeBtn);

    const body = document.createElement("div");
    body.className = "pwrh-body";

    container.appendChild(header);
    container.appendChild(body);
    document.documentElement.appendChild(container);

    makeDraggable(header, container, domain);
    popupEl = container;
    return { container, body };
  }

  function clearElement(el) {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function renderSavedRulesView(body, record, input, options) {
    const showPendingNotice = Boolean(options && options.showPendingNotice);
    clearElement(body);

    const meta = document.createElement("div");
    meta.className = "pwrh-meta";
    meta.textContent = `마지막 기록 날짜: ${record.updatedAt}`;
    body.appendChild(meta);

    if (record.rules.length > 0) {
      const list = document.createElement("ul");
      list.className = "pwrh-rule-list";

      record.rules.forEach((rule, index) => {
        const item = document.createElement("li");
        item.className = "pwrh-rule-item";

        const ruleSpan = document.createElement("span");
        ruleSpan.className = "pwrh-rule-text";
        ruleSpan.textContent = rule;

        const btnGroup = document.createElement("div");
        btnGroup.className = "pwrh-rule-btns";

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "pwrh-rule-edit-btn";
        editBtn.setAttribute("aria-label", "규칙 수정");
        editBtn.textContent = "✎";

        const deleteBtn = document.createElement("button");
        deleteBtn.type = "button";
        deleteBtn.className = "pwrh-rule-delete-btn";
        deleteBtn.setAttribute("aria-label", "규칙 삭제");
        deleteBtn.textContent = "×";

        editBtn.addEventListener("click", () => {
          clearElement(item);
          item.className = "pwrh-rule-item pwrh-rule-editing";

          const editInput = document.createElement("input");
          editInput.type = "text";
          editInput.className = "pwrh-rule-edit-input";
          editInput.value = rule;

          const saveEditBtn = document.createElement("button");
          saveEditBtn.type = "button";
          saveEditBtn.className = "pwrh-inline-save-btn";
          saveEditBtn.textContent = "저장";

          const cancelEditBtn = document.createElement("button");
          cancelEditBtn.type = "button";
          cancelEditBtn.className = "pwrh-inline-cancel-btn";
          cancelEditBtn.textContent = "취소";

          saveEditBtn.addEventListener("click", async () => {
            const nextText = normalizeText(editInput.value);
            if (!nextText) {
              return;
            }
            const allRecords = await loadAllRecords();
            const current = normalizeRecord(record.domain, allRecords[record.domain]);
            const nextRules = current.rules.map((r, i) => (i === index ? nextText : r));
            const nextDeleted = current.deletedRules.filter((r) => r !== nextText);
            const updated = await writeDomainRecord(record.domain, {
              ...current,
              rules: Array.from(new Set(nextRules)),
              deletedRules: nextDeleted,
              updatedAt: getTodayDateString()
            });
            renderSavedRulesView(body, updated, input, { showPendingNotice });
          });

          cancelEditBtn.addEventListener("click", () => {
            renderSavedRulesView(body, record, input, { showPendingNotice });
          });

          item.appendChild(editInput);
          item.appendChild(saveEditBtn);
          item.appendChild(cancelEditBtn);
          editInput.focus();
        });

        deleteBtn.addEventListener("click", async () => {
          const allRecords = await loadAllRecords();
          const current = normalizeRecord(record.domain, allRecords[record.domain]);
          const nextRules = current.rules.filter((r) => r !== rule);
          const nextDeleted = Array.from(new Set([...current.deletedRules, rule]));
          const updated = await writeDomainRecord(record.domain, {
            ...current,
            rules: nextRules,
            deletedRules: nextDeleted
          });
          if (updated.rules.length === 0) {
            renderManualInputView(body, record.domain, input);
            applyPopupPosition(input, updated.popupPosition);
          } else {
            renderSavedRulesView(body, updated, input, { showPendingNotice });
          }
        });

        btnGroup.appendChild(editBtn);
        btnGroup.appendChild(deleteBtn);
        item.appendChild(ruleSpan);
        item.appendChild(btnGroup);
        list.appendChild(item);
      });

      body.appendChild(list);

      const addRow = document.createElement("div");
      addRow.className = "pwrh-add-rule-row";

      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "pwrh-add-rule-btn";
      addBtn.textContent = "+ 규칙 추가";

      addBtn.addEventListener("click", () => {
        clearElement(addRow);
        const addInput = document.createElement("input");
        addInput.type = "text";
        addInput.className = "pwrh-rule-edit-input";
        addInput.placeholder = "새 규칙 입력";

        const confirmBtn = document.createElement("button");
        confirmBtn.type = "button";
        confirmBtn.className = "pwrh-inline-save-btn";
        confirmBtn.textContent = "추가";

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "pwrh-inline-cancel-btn";
        cancelBtn.textContent = "취소";

        confirmBtn.addEventListener("click", async () => {
          const newRule = normalizeText(addInput.value);
          if (!newRule) {
            return;
          }
          const allRecords = await loadAllRecords();
          const current = normalizeRecord(record.domain, allRecords[record.domain]);
          const nextDeleted = current.deletedRules.filter((r) => r !== newRule);
          const updated = await writeDomainRecord(record.domain, {
            ...current,
            rules: Array.from(new Set([...current.rules, newRule])),
            deletedRules: nextDeleted,
            updatedAt: getTodayDateString()
          });
          renderSavedRulesView(body, updated, input, { showPendingNotice });
        });

        cancelBtn.addEventListener("click", () => {
          renderSavedRulesView(body, record, input, { showPendingNotice });
        });

        addRow.appendChild(addInput);
        addRow.appendChild(confirmBtn);
        addRow.appendChild(cancelBtn);
        addInput.focus();
      });

      addRow.appendChild(addBtn);
      body.appendChild(addRow);
    }

    if (showPendingNotice && record.pendingRules.length > 0) {
      const pendingBox = document.createElement("div");
      pendingBox.className = "pwrh-pending-box";

      const pendingHeader = document.createElement("div");
      pendingHeader.className = "pwrh-pending-title";
      pendingHeader.textContent = "변경 감지된 안내 (기존 비밀번호 기준 유지 중)";
      pendingBox.appendChild(pendingHeader);

      const pendingList = document.createElement("ul");
      pendingList.className = "pwrh-pending-list";

      record.pendingRules.forEach((pendingRule) => {
        const li = document.createElement("li");
        li.className = "pwrh-pending-item";
        li.textContent = pendingRule;
        pendingList.appendChild(li);
      });
      pendingBox.appendChild(pendingList);

      const replaceActions = document.createElement("div");
      replaceActions.className = "pwrh-pending-actions";

      const replaceBtn = document.createElement("button");
      replaceBtn.type = "button";
      replaceBtn.className = "pwrh-replace-btn";
      replaceBtn.textContent = "새 규칙으로 교체";
      replaceBtn.addEventListener("click", async () => {
        const allRecords = await loadAllRecords();
        const current = normalizeRecord(record.domain, allRecords[record.domain]);
        const promotedRules =
          current.pendingRules.length > 0 ? current.pendingRules : record.pendingRules;
        const promotedSet = new Set(promotedRules);
        const nextDeleted = current.deletedRules.filter((r) => !promotedSet.has(r));
        const promotedRecord = await writeDomainRecord(record.domain, {
          ...current,
          rules: Array.from(promotedSet),
          pendingRules: [],
          deletedRules: nextDeleted,
          updatedAt: getTodayDateString()
        });
        renderSavedRulesView(body, promotedRecord, input, { showPendingNotice: false });
        applyPopupPosition(input, promotedRecord.popupPosition);
      });

      replaceActions.appendChild(replaceBtn);
      pendingBox.appendChild(replaceActions);
      body.appendChild(pendingBox);
    }
  }

  function renderManualInputView(body, domain, input) {
    clearElement(body);

    const notice = document.createElement("p");
    notice.className = "pwrh-notice";
    notice.textContent = "자동 조회에 실패했습니다. 비밀번호 생성 규칙을 직접 입력하시겠습니까?";
    body.appendChild(notice);

    const textarea = document.createElement("textarea");
    textarea.className = "pwrh-textarea";
    textarea.rows = 3;
    textarea.placeholder = "예: 영문, 숫자, 특수문자 조합 8자 이상\n동일 문자 연속 불가";
    body.appendChild(textarea);

    const errorMsg = document.createElement("div");
    errorMsg.className = "pwrh-error";
    body.appendChild(errorMsg);

    const actions = document.createElement("div");
    actions.className = "pwrh-actions";

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "pwrh-save-btn";
    saveBtn.textContent = "저장";

    saveBtn.addEventListener("click", () => {
      const lines = textarea.value
        .split(/\n+/)
        .map(normalizeText)
        .filter(Boolean);

      if (lines.length === 0) {
        errorMsg.textContent = "저장할 비밀번호 생성 규칙을 입력해 주세요.";
        return;
      }

      saveDomainRules(domain, lines).then((savedRecord) => {
        if (savedRecord) {
          renderSavedRulesView(body, savedRecord, input, { showPendingNotice: false });
          applyPopupPosition(input, savedRecord.popupPosition);
        }
      });
    });

    actions.appendChild(saveBtn);
    body.appendChild(actions);
  }

  async function processDomainRules(domain, input) {
    const allRecords = await loadAllRecords();
    let record = normalizeRecord(domain, allRecords[domain]);
    const extractedRules = extractPasswordRules(input);

    // 1) Restore any previously deleted rules that reappear on the page silently.
    if (record.deletedRules.length > 0 && extractedRules.length > 0) {
      const extractedSet = new Set(extractedRules);
      const restored = record.deletedRules.filter((r) => extractedSet.has(r));
      if (restored.length > 0) {
        const restoredSet = new Set(restored);
        record = await writeDomainRecord(domain, {
          ...record,
          rules: Array.from(new Set([...record.rules, ...restored])),
          deletedRules: record.deletedRules.filter((r) => !restoredSet.has(r))
        });
      }
    }

    const deletedSet = new Set(record.deletedRules);
    const activeExtracted = extractedRules.filter((r) => !deletedSet.has(r));

    // 2) No saved rules yet: save immediately if extraction succeeded.
    if (record.rules.length === 0) {
      if (activeExtracted.length > 0) {
        const saved = await saveDomainRules(domain, activeExtracted);
        return { record: saved, showPendingNotice: false };
      }
      return { record, showPendingNotice: false };
    }

    // 3) Existing rules present: check if extracted rules differ from saved rules.
    if (activeExtracted.length > 0 && !areRuleSetsEqual(record.rules, activeExtracted)) {
      if (isPasswordChangeOrSignupContext(input)) {
        // Promote new rules officially in signup/change/reset context.
        const promoted = await writeDomainRecord(domain, {
          ...record,
          rules: Array.from(new Set(activeExtracted)),
          pendingRules: [],
          updatedAt: getTodayDateString()
        });
        return { record: promoted, showPendingNotice: false };
      }

      // Normal login context: preserve baseline rules & updatedAt, store pendingRules.
      if (!areRuleSetsEqual(record.pendingRules, activeExtracted)) {
        record = await writeDomainRecord(domain, {
          ...record,
          pendingRules: Array.from(new Set(activeExtracted))
        });
      }

      if (!hasNotifiedPendingInSession(domain)) {
        markNotifiedPendingInSession(domain);
        return { record, showPendingNotice: true };
      }
    }

    return { record, showPendingNotice: false };
  }

  async function handlePasswordFocus(event) {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.type !== "password") {
      return;
    }

    const rawDomain = extractRootDomain(window.location.hostname);
    if (!rawDomain) {
      return;
    }

    const allRecords = await loadAllRecords();
    const domain = resolveCanonicalDomain(allRecords, rawDomain);

    const { record, showPendingNotice } = await processDomainRules(domain, input);
    const { body } = createPopupShell(domain);

    if (record.rules.length > 0) {
      renderSavedRulesView(body, record, input, { showPendingNotice });
      applyPopupPosition(input, record.popupPosition);
      return;
    }

    renderManualInputView(body, domain, input);
    applyPopupPosition(input, record.popupPosition);
  }

  function bindPasswordInput(input) {
    if (!(input instanceof HTMLInputElement)) {
      return;
    }
    if (input.type !== "password" || input.dataset.pwrhBound === "1") {
      return;
    }
    input.dataset.pwrhBound = "1";
    input.addEventListener("focus", handlePasswordFocus);
  }

  function scanPasswordInputs(root) {
    if (!root || !(root instanceof Element || root instanceof Document)) {
      return;
    }
    if (root instanceof HTMLInputElement && root.type === "password") {
      bindPasswordInput(root);
    }
    const inputs = root.querySelectorAll('input[type="password"]');
    inputs.forEach(bindPasswordInput);
  }

  function observeDynamicForms() {
    const observer = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        if (mutation.type === "attributes" && mutation.target instanceof HTMLInputElement) {
          bindPasswordInput(mutation.target);
          return;
        }
        mutation.addedNodes.forEach((node) => {
          if (node instanceof Element) {
            scanPasswordInputs(node);
          }
        });
      });
    });

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["type"]
    });
  }

  scanPasswordInputs(document);
  observeDynamicForms();
})();
