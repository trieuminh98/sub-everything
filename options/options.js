// Sub Everything — Settings Page (Manage Auto-enabled Sites, Hidden Sites, Saved Notes)

async function render() {
  const data = await chrome.storage.local.get(["autoDomains", "hiddenDomains", "savedNotes"]);
  const autoDomains = data.autoDomains || {};
  const hiddenDomains = data.hiddenDomains || {};
  const notes = Array.isArray(data.savedNotes) ? data.savedNotes : [];

  const autoKeys = Object.keys(autoDomains).filter((k) => autoDomains[k]).sort();
  const autoList = document.getElementById("auto-list");
  autoList.innerHTML = "";
  document.getElementById("auto-empty").style.display = autoKeys.length ? "none" : "block";
  for (const domain of autoKeys) {
    const li = document.createElement("li");
    li.className = "opt-row";
    li.innerHTML = `<span>${domain}</span>`;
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
    li.innerHTML = `<span>${domain}</span>`;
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

  document.getElementById("notes-summary").textContent = `${notes.length} saved ${notes.length === 1 ? "line" : "lines"}`;
  document.getElementById("btn-copy-notes").disabled = notes.length === 0;
  document.getElementById("btn-clear-notes").disabled = notes.length === 0;
}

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
