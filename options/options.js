// Sub Everything — Settings Page (Manage Auto-enabled Sites, Hidden Sites, Saved Notes)

async function render() {
  const data = await chrome.storage.local.get(["autoDomains", "hiddenDomains", "savedNotes", "customGlossary", "customSelectors"]);
  const autoDomains = data.autoDomains || {};
  const hiddenDomains = data.hiddenDomains || {};
  const customSelectors = data.customSelectors || {};
  const notes = Array.isArray(data.savedNotes) ? data.savedNotes : [];
  const glossary = Array.isArray(data.customGlossary) ? data.customGlossary : [];

  const autoKeys = Object.keys(autoDomains).filter((k) => autoDomains[k]).sort();
  const autoList = document.getElementById("auto-list");
  autoList.innerHTML = "";
  document.getElementById("auto-empty").style.display = autoKeys.length ? "none" : "block";
  for (const domain of autoKeys) {
    const li = document.createElement("li");
    li.className = "opt-row";
    const span = document.createElement("span");
    span.textContent = domain;
    li.appendChild(span);
    const btn = document.createElement("button");
    btn.className = "link-btn";
    btn.type = "button";
    btn.textContent = "Remove";
    btn.addEventListener("click", async () => {
      delete autoDomains[domain];
      await chrome.storage.local.set({ autoDomains });
      render();
    });
    li.appendChild(btn);
    autoList.appendChild(li);
  }

  const hiddenKeys = Object.keys(hiddenDomains).filter((k) => hiddenDomains[k]).sort();
  const hiddenList = document.getElementById("hidden-list");
  hiddenList.innerHTML = "";
  document.getElementById("hidden-empty").style.display = hiddenKeys.length ? "none" : "block";
  for (const domain of hiddenKeys) {
    const li = document.createElement("li");
    li.className = "opt-row";
    const span = document.createElement("span");
    span.textContent = domain;
    li.appendChild(span);
    const btn = document.createElement("button");
    btn.className = "link-btn";
    btn.type = "button";
    btn.textContent = "Show icon again";
    btn.addEventListener("click", async () => {
      delete hiddenDomains[domain];
      await chrome.storage.local.set({ hiddenDomains });
      render();
    });
    li.appendChild(btn);
    hiddenList.appendChild(li);
  }

  const selKeys = Object.keys(customSelectors).filter((k) => customSelectors[k]).sort();
  const selList = document.getElementById("selector-list");
  selList.innerHTML = "";
  document.getElementById("selector-empty").style.display = selKeys.length ? "none" : "block";
  for (const domain of selKeys) {
    const li = document.createElement("li");
    li.className = "opt-row";
    const info = document.createElement("span");
    const strong = document.createElement("strong");
    strong.textContent = domain;
    const code = document.createElement("code");
    code.className = "opt-kbd";
    code.textContent = customSelectors[domain];
    info.append(strong, document.createTextNode(" "), code);
    const btn = document.createElement("button");
    btn.className = "link-btn";
    btn.type = "button";
    btn.textContent = "Remove";
    btn.addEventListener("click", async () => {
      delete customSelectors[domain];
      await chrome.storage.local.set({ customSelectors });
      render();
    });
    li.appendChild(info);
    li.appendChild(btn);
    selList.appendChild(li);
  }

  document.getElementById("glossary-input").value = glossary.join(", ");
  document.getElementById("glossary-status").textContent = `${glossary.length} custom ${glossary.length === 1 ? "term" : "terms"}`;
  document.getElementById("notes-summary").textContent = `${notes.length} saved ${notes.length === 1 ? "line" : "lines"}`;
  document.getElementById("btn-export-anki").disabled = notes.length === 0;
  document.getElementById("btn-copy-notes").disabled = notes.length === 0;
  document.getElementById("btn-clear-notes").disabled = notes.length === 0;
}

function csvCell(val) {
  const s = String(val || "").replace(/"/g, '""');
  return `"${s}"`;
}

function downloadTextFile(filename, content, mime = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

document.getElementById("btn-save-glossary").addEventListener("click", async () => {
  const raw = document.getElementById("glossary-input").value || "";
  const terms = Array.from(
    new Set(raw.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean)),
  ).slice(0, 200);
  await chrome.storage.local.set({ customGlossary: terms });
  const btn = document.getElementById("btn-save-glossary");
  btn.textContent = "Saved ✓";
  document.getElementById("glossary-status").textContent = `${terms.length} custom ${terms.length === 1 ? "term" : "terms"}`;
  setTimeout(() => { btn.textContent = "Save glossary"; }, 1200);
});

document.getElementById("btn-export-anki").addEventListener("click", async () => {
  const { savedNotes = [] } = await chrome.storage.local.get(["savedNotes"]);
  if (!savedNotes.length) return;
  const rows = savedNotes.map((n) => {
    const front = n.src || "";
    const backParts = [n.translated || ""];
    if (n.context) backParts.push(`Context: ${n.context}`);
    if (n.title || n.domain) backParts.push(`[${n.time || "00:00"}] ${n.title || n.domain}`);
    return `${csvCell(front)},${csvCell(backParts.filter(Boolean).join(" — "))}`;
  });
  downloadTextFile("sub-everything-anki.csv", `\uFEFF${rows.join("\n")}\n`, "text/csv;charset=utf-8");
});

document.getElementById("btn-copy-notes").addEventListener("click", async () => {
  const { savedNotes = [] } = await chrome.storage.local.get(["savedNotes"]);
  if (!savedNotes.length) return;
  const md = savedNotes
    .map((n) => `- **[${n.time || "00:00"}]** ${n.src}\n  - ${n.translated} *(${n.title || n.domain || ""})*`)
    .join("\n");
  await navigator.clipboard.writeText(md);
  const btn = document.getElementById("btn-copy-notes");
  btn.textContent = "Copied ✓";
  setTimeout(() => { btn.textContent = "Copy Markdown"; }, 1400);
});

document.getElementById("btn-clear-notes").addEventListener("click", async () => {
  await chrome.storage.local.set({ savedNotes: [] });
  render();
});

render();
