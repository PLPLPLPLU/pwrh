(function () {
  "use strict";

  if (window.__PWG_INITIALIZED__) {
    return;
  }
  window.__PWG_INITIALIZED__ = true;

  const {
    getTodayDateString,
    normalizeText,
    extractRootDomain,
    uniqueStringList,
    normalizeRecord,
    loadAllRecords,
    saveAllRecords,
    clearElement,
    createButton
  } = window.PWGShared;

  const POPUP_ID = "pwg-floating-popup";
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

  const notifiedPendingDomainsInMemory = new Set();
  let popupEl = null;
  let hasUserDragged = false;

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

  async function updateDomainRecord(domain, updater) {
    const records = await loadAllRecords();
    const current = normalizeRecord(domain, records[domain]);
    const nextRecord = typeof updater === "function" ? updater(current) : updater;
    records[domain] = nextRecord;
    await saveAllRecords(records);
    return nextRecord;
  }

  function saveDomainRules(domain, rules) {
    return updateDomainRecord(domain, (existing) => ({
      ...existing,
      rules: uniqueStringList(rules),
      pendingRules: [],
      updatedAt: getTodayDateString()
    }));
  }

  function savePopupPosition(domain, position) {
    if (!domain || !position) {
      return Promise.resolve(null);
    }
    return updateDomainRecord(domain, (existing) => ({
      ...existing,
      popupPosition: {
        left: Math.round(position.left),
        top: Math.round(position.top)
      }
    }));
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

  function stripTrailingPunctuation(text) {
    return normalizeText(text).replace(/[.!?]+$/g, "").trim();
  }

  function isRuleSubsumedBy(shorter, longer) {
    const cleanShort = stripTrailingPunctuation(shorter);
    const cleanLong = stripTrailingPunctuation(longer);
    if (!cleanShort || !cleanLong || cleanShort.length > cleanLong.length) {
      return false;
    }
    if (cleanShort === cleanLong) {
      return true;
    }

    const matchIndex = cleanLong.indexOf(cleanShort);
    if (matchIndex !== -1) {
      const startsWithDigit = /^\d/.test(cleanShort);
      const prevChar = matchIndex > 0 ? cleanLong[matchIndex - 1] : "";
      if (!startsWithDigit || !/\d/.test(prevChar)) {
        return true;
      }
    }

    const minMatch = cleanShort.match(/^(\d+)자 이상$/);
    const maxMatch = cleanShort.match(/^(\d+)자 이하$/);
    if (minMatch || maxMatch) {
      const rangeRegex = /(\d+)\s*[~\-～]\s*(\d+)\s*자/g;
      let rangeMatch = rangeRegex.exec(cleanLong);
      while (rangeMatch) {
        if (minMatch && rangeMatch[1] === minMatch[1]) {
          return true;
        }
        if (maxMatch && rangeMatch[2] === maxMatch[1]) {
          return true;
        }
        rangeMatch = rangeRegex.exec(cleanLong);
      }
    }

    return false;
  }

  function consolidateRules(rules) {
    return rules.filter((candidate, index) => {
      return !rules.some((other, otherIndex) => {
        if (index === otherIndex) {
          return false;
        }
        const cleanCandidate = stripTrailingPunctuation(candidate);
        const cleanOther = stripTrailingPunctuation(other);
        if (cleanCandidate === cleanOther) {
          return otherIndex < index;
        }
        return isRuleSubsumedBy(candidate, other);
      });
    });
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

    return consolidateRules(rules);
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
      headerEl.classList.remove("pwg-dragging");
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);

      const rect = containerEl.getBoundingClientRect();
      savePopupPosition(domain, { left: rect.left, top: rect.top });
    }

    headerEl.addEventListener("mousedown", (event) => {
      if (event.button !== 0 || event.target.closest(".pwg-close-btn")) {
        return;
      }
      event.preventDefault();
      isDragging = true;
      hasUserDragged = true;
      const rect = containerEl.getBoundingClientRect();
      offsetX = event.clientX - rect.left;
      offsetY = event.clientY - rect.top;
      headerEl.classList.add("pwg-dragging");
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
    container.className = "pwg-popup";
    container.setAttribute("role", "dialog");
    container.setAttribute("aria-label", "비밀번호 생성 규칙 도우미");

    const header = document.createElement("div");
    header.className = "pwg-header";

    const titleWrap = document.createElement("div");
    titleWrap.className = "pwg-title-wrap";

    const title = document.createElement("span");
    title.className = "pwg-title";
    title.textContent = "PWG";

    const domainBadge = document.createElement("span");
    domainBadge.className = "pwg-domain";
    domainBadge.textContent = domain;

    titleWrap.appendChild(title);
    titleWrap.appendChild(domainBadge);

    const closeBtn = createButton({
      className: "pwg-close-btn",
      ariaLabel: "닫기",
      text: "×",
      onClick: removePopup
    });

    header.appendChild(titleWrap);
    header.appendChild(closeBtn);

    const body = document.createElement("div");
    body.className = "pwg-body";

    container.appendChild(header);
    container.appendChild(body);
    document.documentElement.appendChild(container);

    makeDraggable(header, container, domain);
    popupEl = container;
    return { container, body };
  }

  function mountInlineRuleEditor(container, { initialValue, placeholder, saveLabel, onSave, onCancel }) {
    clearElement(container);

    const inputEl = document.createElement("input");
    inputEl.type = "text";
    inputEl.className = "pwg-rule-edit-input";
    if (initialValue) {
      inputEl.value = initialValue;
    }
    if (placeholder) {
      inputEl.placeholder = placeholder;
    }

    const saveBtn = createButton({
      className: "pwg-inline-save-btn",
      text: saveLabel,
      onClick: () => {
        const nextText = normalizeText(inputEl.value);
        if (nextText) {
          onSave(nextText);
        }
      }
    });

    const cancelBtn = createButton({
      className: "pwg-inline-cancel-btn",
      text: "취소",
      onClick: onCancel
    });

    container.appendChild(inputEl);
    container.appendChild(saveBtn);
    container.appendChild(cancelBtn);
    inputEl.focus();
  }

  function createRuleListItem(rule, index, record, body, input, showPendingNotice) {
    const item = document.createElement("li");
    item.className = "pwg-rule-item";

    const ruleSpan = document.createElement("span");
    ruleSpan.className = "pwg-rule-text";
    ruleSpan.textContent = rule;

    const btnGroup = document.createElement("div");
    btnGroup.className = "pwg-rule-btns";

    const editBtn = createButton({
      className: "pwg-rule-edit-btn",
      ariaLabel: "규칙 수정",
      text: "✎",
      onClick: () => {
        item.className = "pwg-rule-item pwg-rule-editing";
        mountInlineRuleEditor(item, {
          initialValue: rule,
          saveLabel: "저장",
          onSave: async (nextText) => {
            const updated = await updateDomainRecord(record.domain, (current) => ({
              ...current,
              rules: uniqueStringList(current.rules.map((r, i) => (i === index ? nextText : r))),
              deletedRules: current.deletedRules.filter((r) => r !== nextText),
              updatedAt: getTodayDateString()
            }));
            renderSavedRulesView(body, updated, input, { showPendingNotice });
          },
          onCancel: () => renderSavedRulesView(body, record, input, { showPendingNotice })
        });
      }
    });

    const deleteBtn = createButton({
      className: "pwg-rule-delete-btn",
      ariaLabel: "규칙 삭제",
      text: "×",
      onClick: async () => {
        const updated = await updateDomainRecord(record.domain, (current) => ({
          ...current,
          rules: current.rules.filter((r) => r !== rule),
          deletedRules: uniqueStringList([...current.deletedRules, rule])
        }));
        if (updated.rules.length === 0) {
          renderManualInputView(body, record.domain, input);
          applyPopupPosition(input, updated.popupPosition);
        } else {
          renderSavedRulesView(body, updated, input, { showPendingNotice });
        }
      }
    });

    btnGroup.appendChild(editBtn);
    btnGroup.appendChild(deleteBtn);
    item.appendChild(ruleSpan);
    item.appendChild(btnGroup);
    return item;
  }

  function createAddRuleRow(record, body, input, showPendingNotice) {
    const addRow = document.createElement("div");
    addRow.className = "pwg-add-rule-row";

    const addBtn = createButton({
      className: "pwg-add-rule-btn",
      text: "+ 규칙 추가",
      onClick: () => {
        mountInlineRuleEditor(addRow, {
          placeholder: "새 규칙 입력",
          saveLabel: "추가",
          onSave: async (newRule) => {
            const updated = await updateDomainRecord(record.domain, (current) => ({
              ...current,
              rules: uniqueStringList([...current.rules, newRule]),
              deletedRules: current.deletedRules.filter((r) => r !== newRule),
              updatedAt: getTodayDateString()
            }));
            renderSavedRulesView(body, updated, input, { showPendingNotice });
          },
          onCancel: () => renderSavedRulesView(body, record, input, { showPendingNotice })
        });
      }
    });

    addRow.appendChild(addBtn);
    return addRow;
  }

  function createPendingRulesBox(record, body, input) {
    const pendingBox = document.createElement("div");
    pendingBox.className = "pwg-pending-box";

    const pendingHeader = document.createElement("div");
    pendingHeader.className = "pwg-pending-title";
    pendingHeader.textContent = "변경 감지 안내 (기존 비밀번호 기준 유지 중)";
    pendingBox.appendChild(pendingHeader);

    const pendingList = document.createElement("ul");
    pendingList.className = "pwg-pending-list";

    record.pendingRules.forEach((pendingRule) => {
      const li = document.createElement("li");
      li.className = "pwg-pending-item";
      li.textContent = pendingRule;
      pendingList.appendChild(li);
    });
    pendingBox.appendChild(pendingList);

    const replaceActions = document.createElement("div");
    replaceActions.className = "pwg-pending-actions";

    const replaceBtn = createButton({
      className: "pwg-replace-btn",
      text: "새 규칙으로 교체",
      onClick: async () => {
        const promotedRecord = await updateDomainRecord(record.domain, (current) => {
          const promotedRules =
            current.pendingRules.length > 0 ? current.pendingRules : record.pendingRules;
          const promotedSet = new Set(promotedRules);
          return {
            ...current,
            rules: uniqueStringList(promotedRules),
            pendingRules: [],
            deletedRules: current.deletedRules.filter((r) => !promotedSet.has(r)),
            updatedAt: getTodayDateString()
          };
        });
        renderSavedRulesView(body, promotedRecord, input, { showPendingNotice: false });
        applyPopupPosition(input, promotedRecord.popupPosition);
      }
    });

    replaceActions.appendChild(replaceBtn);
    pendingBox.appendChild(replaceActions);
    return pendingBox;
  }

  function renderSavedRulesView(body, record, input, options) {
    const showPendingNotice = Boolean(options && options.showPendingNotice);
    clearElement(body);

    const meta = document.createElement("div");
    meta.className = "pwg-meta";
    meta.textContent = `마지막 기록 날짜: ${record.updatedAt}`;
    body.appendChild(meta);

    if (record.rules.length > 0) {
      const list = document.createElement("ul");
      list.className = "pwg-rule-list";
      record.rules.forEach((rule, index) => {
        list.appendChild(createRuleListItem(rule, index, record, body, input, showPendingNotice));
      });
      body.appendChild(list);
      body.appendChild(createAddRuleRow(record, body, input, showPendingNotice));
    }

    if (showPendingNotice && record.pendingRules.length > 0) {
      body.appendChild(createPendingRulesBox(record, body, input));
    }
  }

  function renderManualInputView(body, domain, input) {
    clearElement(body);

    const notice = document.createElement("p");
    notice.className = "pwg-notice";
    notice.textContent = "자동 조회에 실패했습니다. 비밀번호 생성 규칙을 직접 입력하시겠습니까?";
    body.appendChild(notice);

    const textarea = document.createElement("textarea");
    textarea.className = "pwg-textarea";
    textarea.rows = 3;
    textarea.placeholder = "예: 영문, 숫자, 특수문자 조합 8자 이상\n동일 문자 연속 불가";
    body.appendChild(textarea);

    const errorMsg = document.createElement("div");
    errorMsg.className = "pwg-error";
    body.appendChild(errorMsg);

    const actions = document.createElement("div");
    actions.className = "pwg-actions";

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "pwg-save-btn";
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
        record = await updateDomainRecord(domain, (current) => ({
          ...current,
          rules: uniqueStringList([...current.rules, ...restored]),
          deletedRules: current.deletedRules.filter((r) => !restoredSet.has(r))
        }));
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
        const promoted = await updateDomainRecord(domain, (current) => ({
          ...current,
          rules: uniqueStringList(activeExtracted),
          pendingRules: [],
          updatedAt: getTodayDateString()
        }));
        return { record: promoted, showPendingNotice: false };
      }

      // Normal login context: preserve baseline rules & updatedAt, store pendingRules.
      if (!areRuleSetsEqual(record.pendingRules, activeExtracted)) {
        record = await updateDomainRecord(domain, (current) => ({
          ...current,
          pendingRules: uniqueStringList(activeExtracted)
        }));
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
