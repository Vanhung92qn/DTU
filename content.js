(() => {
  const SYSTEM_PROMPT = "Expert MCQ solver. Reply ONLY with the correct option index (0-N).";

  let busy = false;

  const STATS_KEY = "__drh_stats";
  function loadStats() {
    try { return JSON.parse(localStorage.getItem(STATS_KEY)) || {}; } catch { return {}; }
  }
  function addStats(provider, prompt, completion, thinking = 0) {
    const s = loadStats();
    const p = s[provider] || { calls: 0, prompt: 0, completion: 0, thinking: 0, total: 0 };
    p.calls += 1;
    p.prompt += prompt || 0;
    p.completion += completion || 0;
    p.thinking += thinking || 0;
    p.total = p.prompt + p.completion + p.thinking;
    s[provider] = p;
    s._last = { provider, prompt, completion, thinking, at: new Date().toISOString() };
    localStorage.setItem(STATS_KEY, JSON.stringify(s));
  }
  window.__s = () => { const s = loadStats(); console.table(s); return s; };
  window.__sReset = () => { localStorage.removeItem(STATS_KEY); return "reset"; };

  function extractQuestion() {
    const fieldset = document.querySelector("div.samigo-question-callout fieldset");
    if (!fieldset) throw new Error("no-fieldset");
    const questionText = Array.from(fieldset.childNodes)
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent.trim())
      .filter(Boolean)
      .join(" ");
    const items = document.querySelectorAll("ul.samigo-question li.samigo-question-answer");
    const answers = Array.from(items).map((li) => {
      const clean = li.querySelector("span.samigo-answer-text");
      if (clean) return clean.textContent.trim();
      return (li.querySelector("span.mcAnswerText")?.textContent || "").trim();
    });
    if (!questionText) throw new Error("empty-question");
    if (answers.length < 2) throw new Error("not-enough-answers");
    return { questionText, answers };
  }

  function buildUserText(questionText, answers) {
    return questionText + "\n" + answers.map((a, i) => `${i})${a}`).join("\n");
  }

  function parseIndex(text, n) {
    const re = new RegExp(`[0-${n - 1}]`);
    const m = String(text).match(re);
    if (!m) throw new Error("parse-failed");
    return parseInt(m[0], 10);
  }

  async function callGroq(questionText, answers) {
    const body = {
      model: GROQ_MODEL,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: buildUserText(questionText, answers) },
      ],
      temperature: 0,
      max_tokens: 8,
    };
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + GROQ_API_KEY,
      },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error("groq-" + res.status);
    const u = data?.usage || {};
    addStats("groq", u.prompt_tokens, u.completion_tokens);
    const text = data?.choices?.[0]?.message?.content || "";
    return parseIndex(text, answers.length);
  }

  async function callDeepSeek(questionText, answers, extraUser = null) {
    const messages = [{ role: "system", content: SYSTEM_PROMPT }];
    messages.push({ role: "user", content: buildUserText(questionText, answers) });
    if (extraUser) messages.push({ role: "user", content: extraUser });
    const body = { model: DEEPSEEK_MODEL, messages, max_tokens: 4096 };
    const res = await fetch("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + DEEPSEEK_API_KEY,
      },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error("deepseek-" + res.status);
    const u = data?.usage || {};
    addStats(extraUser ? "deepseek_arbiter" : "deepseek", u.prompt_tokens, u.completion_tokens);
    const text = data?.choices?.[0]?.message?.content || "";
    return parseIndex(text, answers.length);
  }

  async function arbitrate(questionText, answers, groqIdx, dsIdx) {
    const extra =
      `Đã có 2 model trả lời khác nhau:\n` +
      `- Model A (Groq) chọn index ${groqIdx}: "${answers[groqIdx]}"\n` +
      `- Model B (DeepSeek) chọn index ${dsIdx}: "${answers[dsIdx]}"\n` +
      `Hãy phân tích kỹ cả 2 lựa chọn, chỉ ra lựa chọn nào sai ở đâu, rồi kết luận bằng DUY NHẤT một số nguyên là index đúng cuối cùng.`;
    return await callDeepSeek(questionText, answers, extra);
  }

  function clickAnswer(idx) {
    const items = document.querySelectorAll("ul.samigo-question li.samigo-question-answer");
    if (idx < 0 || idx >= items.length) throw new Error("idx-out-of-range");
    const radio = items[idx].querySelector('input[type="radio"]');
    if (!radio) throw new Error("no-radio");
    radio.click();
  }

  async function processQuestion() {
    if (busy) return;
    busy = true;
    try {
      const { questionText, answers } = extractQuestion();
      const [rGroq, rDs] = await Promise.allSettled([
        callGroq(questionText, answers),
        callDeepSeek(questionText, answers),
      ]);
      let finalIdx;
      if (rGroq.status === "fulfilled" && rDs.status === "fulfilled") {
        if (rGroq.value === rDs.value) {
          finalIdx = rGroq.value;
        } else {
          finalIdx = await arbitrate(questionText, answers, rGroq.value, rDs.value);
        }
      } else if (rGroq.status === "fulfilled") {
        finalIdx = rGroq.value;
      } else if (rDs.status === "fulfilled") {
        finalIdx = rDs.value;
      } else {
        throw new Error("both-failed");
      }
      clickAnswer(finalIdx);
    } catch (err) {
      // silent
    } finally {
      busy = false;
    }
  }

  function showStats() {
    const s = loadStats();
    const lines = [];
    for (const [k, v] of Object.entries(s)) {
      if (k === "_last") continue;
      lines.push(
        `${k}: calls=${v.calls}, prompt=${v.prompt}, completion=${v.completion}, thinking=${v.thinking}, total=${v.total}`
      );
    }
    if (s._last) {
      const L = s._last;
      lines.push(
        `\nLần cuối (${L.provider}): prompt=${L.prompt}, completion=${L.completion}, thinking=${L.thinking || 0} @ ${L.at}`
      );
    }
    alert(lines.length ? lines.join("\n") : "Chưa có dữ liệu.");
  }

  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const hasCallout = document.querySelector("div.samigo-question-callout");
        if (!hasCallout) return;
        e.preventDefault();
        e.stopPropagation();
        processQuestion();
        return;
      }
      if (e.altKey && (e.key === "s" || e.key === "S")) {
        e.preventDefault();
        e.stopPropagation();
        showStats();
      }
    },
    true
  );
})();
