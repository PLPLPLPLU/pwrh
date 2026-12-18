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
  let popupBodyEl = null;
  let activeInput = null;
  let activeDomain = "";
  let activeSavedPosition = null;
  let activeSnapshot = "";
  let hasUserDragged = false;
  let viewportRafId = 0;
  let dynamicObserver = null;
  let dynamicRefreshTimer = 0;
  let dynamicInputListenerTarget = null;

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

  const STRONG_RULE_PATTERNS = [
    /\d+\s*자리?\s*(이상|이하|이내|미만|초과)/,
    /\d+\s*[~\-～]\s*\d+\s*자리?/,
    /(영문|대문자|소문자|숫자|특수문자).{0,24}(조합|포함|혼용|혼합|사용|필수|이상)/,
    /(조합|포함|혼용|혼합).{0,24}(영문|대문자|소문자|숫자|특수문자)/,
    /(연속|동일|반복).{0,20}(문자|숫자|금지|불가|제한)/,
    /(문자|숫자).{0,16}(연속|동일|반복).{0,16}(불가|금지|제한)/,
    /(공백|스페이스|띄어쓰기).{0,16}(불가|금지|제외|안\s*됨)/,
    /(아이디|id|생년월일|전화번호|휴대폰|연락처|개인정보).{0,24}(동일|포함|사용).{0,16}(불가|금지|제한|안\s*됨)/i,
    /(at least|minimum|characters|uppercase|lowercase|special character|number)/i
  ];

  const EMPTY_VALIDATION_PATTERN =
    /(입력해\s*주세요|입력하세요|확인해\s*주세요|일치하지\s*않습니다|틀렸습니다|필수\s*입력|필수\s*항목|필수\s*입니다)/;

  const NON_RULE_LABEL_PATTERN =
    /^(비밀번호|새 비밀번호|현재 비밀번호|비밀번호 확인|비밀번호 찾기|비밀번호 변경|비밀번호 재설정|본인\s*확인|본인\s*인증|로그인|회원가입)[.:!\s]*$/;

  function isLikelyPasswordRule(sentence) {
    const text = normalizeText(sentence);
    if (text.length < 4 || text.length > 140) {
      return false;
    }
    if (NON_RULE_LABEL_PATTERN.test(text)) {
      return false;
    }

    const hasStrongRule = STRONG_RULE_PATTERNS.some((pattern) => pattern.test(text));
    if (EMPTY_VALIDATION_PATTERN.test(text) && !hasStrongRule) {
      return false;
    }
    if (hasStrongRule) {
      return true;
    }

    // Fallback: require explicit password context alongside a rule keyword.
    const hasPasswordContext = /(비밀번호|패스워드|password)/i.test(text);
    const hasKeyword = RULE_KEYWORDS.some((keyword) => text.includes(keyword));
    return hasPasswordContext && hasKeyword;
  }

  function extractSentencesFromText(rawText) {
    if (!rawText) {
      return [];
    }
    const candidates = rawText
      .split(/[\n\r]+|(?<=[.!?])\s+|[·•※]/)
      .map((segment) => normalizeText(segment).replace(/^[-*]\s+/, ""))
      .filter((segment) => segment.length >= 4 && segment.length <= 140);

    return candidates.filter(isLikelyPasswordRule);
  }

  function isElementVisible(el) {
    if (!el || !(el instanceof Element)) {
      return false;
    }
    if (el.closest("[hidden]")) {
      return false;
    }
    if (typeof el.checkVisibility === "function") {
      return el.checkVisibility({ checkVisibilityCSS: true });
    }
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") {
      return false;
    }
    return el.getClientRects().length > 0;
  }

  function isExcludedElement(el, ownForm) {
    if (!el || !(el instanceof Element)) {
      return true;
    }
    if (el.closest(`#${POPUP_ID}`)) {
      return true;
    }
    if (el.closest("script, style, noscript, template, svg")) {
      return true;
    }
    if (ownForm) {
      const elForm = el.closest("form");
      if (elForm && elForm !== ownForm) {
        return true;
      }
    }
    return !isElementVisible(el);
  }

  function walkAncestorContainers(input, maxDepth, maxTextLength) {
    const ancestors = [];
    let current = input.parentElement;
    for (let depth = 0; depth < maxDepth && current && current !== document.body; depth += 1) {
      if ((current.textContent || "").length > maxTextLength) {
        break;
      }
      ancestors.push(current);
      current = current.parentElement;
    }
    return ancestors;
  }

  function collectCandidateElements(input) {
    const elements = new Set();
    const ownForm = input.closest("form");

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

    const ancestors = walkAncestorContainers(input, 5, 3500);
    ancestors.forEach((container) => {
      if ((container.textContent || "").length <= 1800) {
        elements.add(container);
      }
      const hintNodes = container.querySelectorAll(
        "p, span, div, li, small, label, strong, em, [role='alert'], [aria-live]"
      );
      hintNodes.forEach((node) => {
        if (!isExcludedElement(node, ownForm)) {
          elements.add(node);
        }
      });
    });

    // Also inspect dedicated rule/guide/alert elements within the form or nearest SPA section.
    const scopeRoot = input.closest("form, fieldset") || ancestors[ancestors.length - 1];
    if (scopeRoot) {
      const scopedGuides = scopeRoot.querySelectorAll(
        "[role='alert'], [aria-live], [class*='pw'], [class*='pass'], [class*='rule'], [class*='guide'], [class*='hint'], [class*='valid'], [class*='error'], [class*='info'], [class*='notice']"
      );
      scopedGuides.forEach((node) => {
        if (!isExcludedElement(node, ownForm) && (node.textContent || "").length <= 800) {
          elements.add(node);
        }
      });
    }

    return Array.from(elements).filter((el) => !isExcludedElement(el, ownForm));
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

    const minMatch = cleanShort.match(/^(\d+)자리? 이상$/);
    const maxMatch = cleanShort.match(/^(\d+)자리? 이하$/);
    if (minMatch || maxMatch) {
      const rangeRegex = /(\d+)\s*[~\-～]\s*(\d+)\s*자리?/g;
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

    ["placeholder", "title"].forEach((attrName) => {
      const attrVal = input.getAttribute(attrName);
      if (attrVal) {
        extractSentencesFromText(attrVal).forEach(addRule);
      }
    });

    const ownForm = input.closest("form");
    const candidateElements = collectCandidateElements(input);
    candidateElements.forEach((el) => {
      if (el.querySelector("input, textarea, select") && el.children.length > 3) {
        return;
      }
      if (ownForm && !el.closest("form") && el.querySelector("form")) {
        return;
      }
      const rawText = typeof el.innerText === "string" ? el.innerText : el.textContent || "";
      const sentences = extractSentencesFromText(rawText);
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

  function setPopupCoordinates(el, left, top) {
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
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
      setPopupCoordinates(popupEl, restored.left, restored.top);
      return;
    }

    const inputRect = input.getBoundingClientRect();
    const preferredLeft = inputRect.left;
    let preferredTop = inputRect.bottom + 8;

    if (preferredTop + popupHeight > window.innerHeight - VIEWPORT_MARGIN) {
      preferredTop = inputRect.top - popupHeight - 8;
    }

    const clamped = clampPosition(preferredLeft, preferredTop, popupWidth, popupHeight);
    setPopupCoordinates(popupEl, clamped.left, clamped.top);
  }

  function clampPopupToViewport() {
    if (!popupEl) {
      return;
    }
    const rect = popupEl.getBoundingClientRect();
    const clamped = clampPosition(rect.left, rect.top, rect.width || 310, rect.height || 180);
    setPopupCoordinates(popupEl, clamped.left, clamped.top);
  }

  function scheduleViewportAdjustment(reason) {
    if (!popupEl || viewportRafId) {
      return;
    }
    viewportRafId = window.requestAnimationFrame(() => {
      viewportRafId = 0;
      if (!popupEl) {
        return;
      }
      if (
        reason === "scroll" &&
        !hasUserDragged &&
        !activeSavedPosition &&
        activeInput &&
        activeInput.isConnected
      ) {
        applyPopupPosition(activeInput, null);
        return;
      }
      clampPopupToViewport();
    });
  }

  function handleWindowResize() {
    scheduleViewportAdjustment("resize");
  }

  function handleWindowScroll() {
    scheduleViewportAdjustment("scroll");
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
      const nextPos = { left: rect.left, top: rect.top };
      activeSavedPosition = nextPos;
      savePopupPosition(domain, nextPos);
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

  function stopDynamicRuleTracking() {
    if (dynamicRefreshTimer) {
      window.clearTimeout(dynamicRefreshTimer);
      dynamicRefreshTimer = 0;
    }
    if (dynamicObserver) {
      dynamicObserver.disconnect();
      dynamicObserver = null;
    }
    if (dynamicInputListenerTarget) {
      dynamicInputListenerTarget.removeEventListener("input", scheduleDynamicRuleRefresh);
      dynamicInputListenerTarget = null;
    }
  }

  function isUserEditingInPopup() {
    if (!popupEl) {
      return false;
    }
    if (popupEl.querySelector(".pwg-rule-editing, .pwg-add-rule-row input")) {
      return true;
    }
    const manualTextarea = popupEl.querySelector(".pwg-textarea");
    return Boolean(manualTextarea && manualTextarea.value.trim().length > 0);
  }

  function getRecordSnapshot(record) {
    return JSON.stringify({
      rules: record ? record.rules : [],
      pendingRules: record ? record.pendingRules : []
    });
  }

  function scheduleDynamicRuleRefresh() {
    if (!popupEl || !activeInput || !activeDomain) {
      return;
    }
    if (dynamicRefreshTimer) {
      window.clearTimeout(dynamicRefreshTimer);
    }
    dynamicRefreshTimer = window.setTimeout(async () => {
      dynamicRefreshTimer = 0;
      if (!popupEl || !popupBodyEl || !activeInput || !activeInput.isConnected || isUserEditingInPopup()) {
        return;
      }
      const { record, showPendingNotice } = await processDomainRules(activeDomain, activeInput);
      const nextSnapshot = getRecordSnapshot(record);
      if (nextSnapshot === activeSnapshot && !showPendingNotice) {
        return;
      }
      activeSnapshot = nextSnapshot;
      activeSavedPosition = record.popupPosition;
      if (record.rules.length > 0) {
        renderSavedRulesView(popupBodyEl, record, activeInput, { showPendingNotice });
        applyPopupPosition(activeInput, record.popupPosition);
      }
    }, 250);
  }

  function startDynamicRuleTracking(input) {
    stopDynamicRuleTracking();
    if (!input || !input.isConnected) {
      return;
    }

    dynamicInputListenerTarget = input;
    // Listen only as a re-scan trigger; never read input.value.
    input.addEventListener("input", scheduleDynamicRuleRefresh);

    const ancestors = walkAncestorContainers(input, 4, 3500);
    const observeTarget =
      input.closest("form, fieldset") ||
      ancestors[ancestors.length - 1] ||
      input.parentElement ||
      document.body;
    if (!observeTarget) {
      return;
    }

    dynamicObserver = new MutationObserver((mutations) => {
      const hasExternalMutation = mutations.some((mutation) => {
        const targetEl =
          mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
        return !targetEl || !targetEl.closest(`#${POPUP_ID}`);
      });
      if (hasExternalMutation) {
        scheduleDynamicRuleRefresh();
      }
    });

    dynamicObserver.observe(observeTarget, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden", "aria-hidden"]
    });
  }

  function removePopup() {
    stopDynamicRuleTracking();
    if (viewportRafId) {
      window.cancelAnimationFrame(viewportRafId);
      viewportRafId = 0;
    }
    if (popupEl && popupEl.parentNode) {
      popupEl.parentNode.removeChild(popupEl);
    }
    popupEl = null;
    popupBodyEl = null;
    activeInput = null;
    activeDomain = "";
    activeSavedPosition = null;
    activeSnapshot = "";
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
    popupBodyEl = body;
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
    activeInput = input;
    activeDomain = domain;
    activeSavedPosition = record.popupPosition;
    activeSnapshot = getRecordSnapshot(record);

    if (record.rules.length > 0) {
      renderSavedRulesView(body, record, input, { showPendingNotice });
      applyPopupPosition(input, record.popupPosition);
    } else {
      renderManualInputView(body, domain, input);
      applyPopupPosition(input, record.popupPosition);
    }

    startDynamicRuleTracking(input);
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

  window.addEventListener("resize", handleWindowResize, { passive: true });
  window.addEventListener("scroll", handleWindowScroll, { passive: true, capture: true });
  scanPasswordInputs(document);
  observeDynamicForms();
})();
