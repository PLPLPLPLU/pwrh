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
      updatedAt: "",
      popupPosition: null,
      aliases: []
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

  function saveDomainRecord(domain, rules) {
    return new Promise((resolve) => {
      if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
        resolve(null);
        return;
      }
      loadAllRecords().then((records) => {
        const existing = records[domain] || createEmptyRecord(domain);
        const updatedRecord = {
          domain,
          rules: Array.from(new Set(rules)),
          pendingRules: Array.isArray(existing.pendingRules) ? existing.pendingRules : [],
          updatedAt: getTodayDateString(),
          popupPosition: existing.popupPosition || null,
          aliases: Array.isArray(existing.aliases) ? existing.aliases : []
        };
        records[domain] = updatedRecord;
        chrome.storage.local.set({ [STORAGE_KEY]: records }, () => {
          resolve(updatedRecord);
        });
      });
    });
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

  function clampPosition(left, top, width, height) {
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
    const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);
    return {
      left: Math.min(Math.max(VIEWPORT_MARGIN, left), maxLeft),
      top: Math.min(Math.max(VIEWPORT_MARGIN, top), maxTop)
    };
  }

  function positionPopupNearInput(input) {
    if (!popupEl || hasUserDragged) {
      return;
    }
    const inputRect = input.getBoundingClientRect();
    const popupRect = popupEl.getBoundingClientRect();
    const popupWidth = popupRect.width || 300;
    const popupHeight = popupRect.height || 180;

    let preferredLeft = inputRect.left;
    let preferredTop = inputRect.bottom + 8;

    if (preferredTop + popupHeight > window.innerHeight - VIEWPORT_MARGIN) {
      preferredTop = inputRect.top - popupHeight - 8;
    }

    const clamped = clampPosition(preferredLeft, preferredTop, popupWidth, popupHeight);
    popupEl.style.left = `${clamped.left}px`;
    popupEl.style.top = `${clamped.top}px`;
  }

  function makeDraggable(headerEl, containerEl) {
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

    makeDraggable(header, container);
    popupEl = container;
    return { container, body };
  }

  function renderSavedRulesView(body, record) {
    while (body.firstChild) {
      body.removeChild(body.firstChild);
    }

    const meta = document.createElement("div");
    meta.className = "pwrh-meta";
    meta.textContent = `마지막 기록 날짜: ${record.updatedAt}`;
    body.appendChild(meta);

    const list = document.createElement("ul");
    list.className = "pwrh-rule-list";

    record.rules.forEach((rule) => {
      const item = document.createElement("li");
      item.className = "pwrh-rule-item";
      item.textContent = rule;
      list.appendChild(item);
    });

    body.appendChild(list);
  }

  function renderManualInputView(body, domain, input) {
    while (body.firstChild) {
      body.removeChild(body.firstChild);
    }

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

      saveDomainRecord(domain, lines).then((savedRecord) => {
        if (savedRecord) {
          renderSavedRulesView(body, savedRecord);
          positionPopupNearInput(input);
        }
      });
    });

    actions.appendChild(saveBtn);
    body.appendChild(actions);
  }

  async function handlePasswordFocus(event) {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.type !== "password") {
      return;
    }

    const domain = extractRootDomain(window.location.hostname);
    if (!domain) {
      return;
    }

    const allRecords = await loadAllRecords();
    const existingRecord = allRecords[domain];

    const { body } = createPopupShell(domain);

    if (existingRecord && Array.isArray(existingRecord.rules) && existingRecord.rules.length > 0) {
      renderSavedRulesView(body, existingRecord);
      positionPopupNearInput(input);
      return;
    }

    const extractedRules = extractPasswordRules(input);
    if (extractedRules.length > 0) {
      const savedRecord = await saveDomainRecord(domain, extractedRules);
      const displayRecord = savedRecord || {
        domain,
        rules: extractedRules,
        updatedAt: getTodayDateString()
      };
      renderSavedRulesView(body, displayRecord);
      positionPopupNearInput(input);
      return;
    }

    renderManualInputView(body, domain, input);
    positionPopupNearInput(input);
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
