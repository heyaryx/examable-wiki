// Zero-dependency Examable Archive (Wikipedia-style)
// Unpacks ONLY the requested .expack (ZIP/DEFLATE) using native DecompressionStream.

const state = {
  catalog: null,
  // packId -> { manifest, papers: Map<paper_code, paperObj> }
  loadedPacks: new Map(),
  activeSubjectCode: null,
  activeYear: null,
  activePaperCode: null,
  answers: {}, // paperCode -> { qnum: opt }
  revealAll: false,
  search: "",
};

const $ = (id) => document.getElementById(id);

// --- Pure Vanilla JS ZIP Reader (native DecompressionStream('deflate-raw')) ---
async function unzipExpack(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const td = new TextDecoder("utf-8");

  // Find End of Central Directory (0x06054b50)
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error("Invalid .expack (not a valid ZIP archive)");

  const totalEntries = view.getUint16(eocd + 10, true);
  let cdOffset = view.getUint32(eocd + 16, true);
  const files = {};

  for (let i = 0; i < totalEntries; i++) {
    if (view.getUint32(cdOffset, true) !== 0x02014b50) {
      throw new Error("Corrupt ZIP central directory");
    }
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localOffset = view.getUint32(cdOffset + 42, true);
    const name = td.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    // Read local header to find data start
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compSlice = bytes.subarray(dataStart, dataStart + compSize);

    let outBytes;
    if (method === 0) {
      outBytes = compSlice;
    } else if (method === 8) {
      const ds = new DecompressionStream("deflate-raw");
      const stream = new Blob([compSlice]).stream().pipeThrough(ds);
      outBytes = new Uint8Array(await new Response(stream).arrayBuffer());
    } else {
      throw new Error(`Unsupported compression method ${method} in ${name}`);
    }
    files[name] = td.decode(outBytes);
  }

  const manifest = JSON.parse(files["manifest.json"]);
  const papers = new Map();
  for (const [path, text] of Object.entries(files)) {
    if (path.startsWith("papers/") && path.endsWith(".json")) {
      const code = path.slice(7, -5);
      papers.set(code, JSON.parse(text));
    }
  }
  return { manifest, papers };
}

async function fetchPack(packEntry) {
  if (state.loadedPacks.has(packEntry.pack_id)) {
    return state.loadedPacks.get(packEntry.pack_id);
  }
  const res = await fetch(`./packs/${packEntry.file}`);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${packEntry.file}`);
  const unpacked = await unzipExpack(await res.arrayBuffer());
  state.loadedPacks.set(packEntry.pack_id, unpacked);
  updateLoadedBadge();
  return unpacked;
}

function updateLoadedBadge() {
  const n = state.loadedPacks.size;
  $("loadedBadge").textContent = `${n} pack${n === 1 ? "" : "s"} decompressed in memory`;
}

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtKB(bytes) {
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function renderSidebar() {
  const tree = $("subjectTree");
  if (!state.catalog) return;

  $("navHome").className = "nav-link" + (!state.activeSubjectCode && !state.activePaperCode ? " active" : "");

  const byLevel = {};
  for (const s of state.catalog.subjects) {
    (byLevel[s.level] ||= []).push(s);
  }

  let html = "";
  for (const [level, list] of Object.entries(byLevel)) {
    html += `<div class="sidebar-heading">${esc(level)}</div>`;
    for (const s of list) {
      const active = state.activeSubjectCode === s.subject_code ? " active" : "";
      const shortName = s.subject.split(" - ")[0];
      html += `<a href="#${esc(s.subject_code)}" class="nav-link${active}" data-subj="${esc(s.subject_code)}">
        <span>${esc(shortName)} (${esc(s.subject_code)})</span>
        <small>${s.full_pack.paper_count}</small>
      </a>`;
    }
  }
  tree.innerHTML = html;

  tree.querySelectorAll("[data-subj]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      $("sidebar").classList.remove("open");
      openSubject(el.dataset.subj);
    });
  });
}

function renderHome() {
  state.activeSubjectCode = null;
  state.activeYear = null;
  state.activePaperCode = null;
  renderSidebar();

  const c = state.catalog;
  const q = state.search.trim().toLowerCase();
  const subjects = c.subjects.filter(
    (s) => !q || s.subject.toLowerCase().includes(q) || s.level.toLowerCase().includes(q)
  );

  let rows = "";
  for (const s of subjects) {
    rows += `<tr>
      <td><a href="#${esc(s.subject_code)}" data-subj="${esc(s.subject_code)}"><strong>${esc(s.subject)}</strong></a></td>
      <td>${esc(s.level)}</td>
      <td>${s.full_pack.paper_count}</td>
      <td>${s.full_pack.question_count.toLocaleString()}</td>
      <td>${fmtKB(s.full_pack.size_bytes)}</td>
    </tr>`;
  }

  $("content").innerHTML = `
    <h1>Examable Archive</h1>
    <p class="lead">A lightweight, offline-capable catalog of Cambridge International (CIE) past-paper MCQs.</p>

    <div class="infobox">
      <strong>${c.total_subjects}</strong> subjects ·
      <strong>${c.total_papers.toLocaleString()}</strong> papers ·
      <strong>${c.total_questions.toLocaleString()}</strong> MCQs ·
      Total archive size: <strong>${(c.total_compressed_bytes / (1024 * 1024)).toFixed(2)} MB</strong>.
      Only the specific <code>.expack</code> module you select is decompressed in your browser.
    </div>

    <h2>Subjects</h2>
    <table class="wiki-table">
      <thead>
        <tr>
          <th>Subject</th>
          <th>Level</th>
          <th>Papers</th>
          <th>Questions</th>
          <th>Pack Size</th>
        </tr>
      </thead>
      <tbody>${rows || `<tr><td colspan="5" class="muted">No matching subjects.</td></tr>`}</tbody>
    </table>
  `;

  $("content").querySelectorAll("[data-subj]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      openSubject(el.dataset.subj);
    });
  });
}

async function openSubject(subjectCode, year = null) {
  const s = state.catalog.subjects.find((x) => x.subject_code === subjectCode);
  if (!s) return renderHome();

  state.activeSubjectCode = subjectCode;
  state.activePaperCode = null;
  state.activeYear = year ?? s.year_packs[0]?.year ?? "all";
  renderSidebar();

  const targetPack =
    state.activeYear === "all"
      ? s.full_pack
      : s.year_packs.find((y) => String(y.year) === String(state.activeYear)) || s.full_pack;

  $("content").innerHTML = `<h1>${esc(s.subject)}</h1><p class="lead">Decompressing <code>${esc(targetPack.file)}</code> (${fmtKB(targetPack.size_bytes)})…</p>`;

  let unpacked;
  try {
    unpacked = await fetchPack(targetPack);
  } catch (err) {
    $("content").innerHTML = `<h1>${esc(s.subject)}</h1><p class="muted">Could not load pack: ${esc(err.message)}</p>`;
    return;
  }

  const q = state.search.trim().toLowerCase();
  const entries = [...unpacked.papers.entries()]
    .filter(([code]) => !q || code.toLowerCase().includes(q))
    .sort((a, b) => a[0].localeCompare(b[0]));

  const yearChips = [
    ...s.year_packs.map((yp) => {
      const loaded = state.loadedPacks.has(yp.pack_id) ? " loaded" : "";
      const active = String(state.activeYear) === String(yp.year) ? " active" : "";
      return `<button class="year-chip${loaded}${active}" data-year="${yp.year}">${yp.year} (${fmtKB(yp.size_bytes)})</button>`;
    }),
    `<button class="year-chip${state.loadedPacks.has(s.full_pack.pack_id) ? " loaded" : ""}${state.activeYear === "all" ? " active" : ""}" data-year="all">All Years (${fmtKB(s.full_pack.size_bytes)})</button>`,
  ].join("");

  const rows = entries
    .map(([code, obj]) => {
      const p = obj.paper || {};
      return `<tr>
        <td><a href="#${esc(code)}" data-paper="${esc(code)}"><strong>${esc(code)}</strong></a></td>
        <td>${esc(p.session || "")}</td>
        <td>${esc(p.year || "")}</td>
        <td>${esc(p.variant || "")}</td>
        <td>${obj.items?.length || 0}</td>
      </tr>`;
    })
    .join("");

  $("content").innerHTML = `
    <h1>${esc(s.subject)}</h1>
    <p class="lead">${esc(s.level)} · Loaded module <code>${esc(targetPack.pack_id)}</code> (${unpacked.manifest.paper_count} papers, ${unpacked.manifest.question_count} MCQs)</p>

    <h2>Select Year Module</h2>
    <div class="year-bar">${yearChips}</div>

    <h2>Papers</h2>
    <table class="wiki-table">
      <thead>
        <tr><th>Paper Code</th><th>Session</th><th>Year</th><th>Variant</th><th>Questions</th></tr>
      </thead>
      <tbody>${rows || `<tr><td colspan="5" class="muted">No papers match your search.</td></tr>`}</tbody>
    </table>
  `;

  $("content").querySelectorAll("[data-year]").forEach((btn) => {
    btn.addEventListener("click", () => openSubject(subjectCode, btn.dataset.year));
  });
  $("content").querySelectorAll("[data-paper]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      openPaper(el.dataset.paper, unpacked);
    });
  });
}

function openPaper(paperCode, unpacked) {
  const obj = unpacked.papers.get(paperCode);
  if (!obj) return;
  state.activePaperCode = paperCode;
  state.revealAll = false;
  const p = obj.paper || {};
  const items = obj.items || [];
  state.answers[paperCode] ||= {};

  const renderQList = () => {
    const ansMap = state.answers[paperCode];
    const answered = Object.keys(ansMap).length;
    const score = items.filter((q) => ansMap[q.n] && ansMap[q.n] === q.ans).length;

    const qHtml = items
      .map((q) => {
        const picked = ansMap[q.n];
        const showAns = Boolean(picked) || state.revealAll;
        const status = picked
          ? picked === q.ans
            ? `Correct (Answer: ${esc(q.ans)})`
            : `Incorrect — Answer: ${esc(q.ans)}`
          : state.revealAll
          ? `Answer: ${esc(q.ans)}`
          : q.qt || "";

        const optsHtml = ["A", "B", "C", "D"]
          .map((opt) => {
            const val = q[opt.toLowerCase()];
            let cls = "opt";
            if (showAns) {
              if (opt === q.ans) cls += " correct";
              else if (picked === opt) cls += " wrong";
            }
            const label = val && val !== opt ? `${opt}. ${val}` : opt;
            return `<button class="${cls}" data-q="${q.n}" data-opt="${opt}">${esc(label)}</button>`;
          })
          .join("");

        const subjCode = paperCode.split("_")[0];
        const imgUrl = `https://raw.githubusercontent.com/heyaryx/examable-wiki/img-${encodeURIComponent(subjCode)}/${encodeURIComponent(paperCode)}/${q.n}.webp`;
        const fallbackUrl = `https://raw.githubusercontent.com/heyaryx/examable-wiki/gh-images/${encodeURIComponent(paperCode)}/${q.n}.png`;
        return `<article class="q-item">
          <div class="q-meta">
            <strong>Question ${q.n}</strong>
            <span>${status}</span>
          </div>
          ${q.qt === "image" ? `<img class="q-img" loading="lazy" src="${imgUrl}" alt="Question ${q.n}" onerror="if(!this.dataset.fb){this.dataset.fb=1;this.src='${fallbackUrl}';}else{this.style.display='none';}" />` : ""}
          ${q.t ? `<p class="q-text">${esc(q.t)}</p>` : ""}
          <div class="opts">${optsHtml}</div>
        </article>`;
      })
      .join("");

    $("content").innerHTML = `
      <h1>${esc(paperCode)}</h1>
      <p class="lead">
        <a href="#" id="backSubj">← ${esc(p.subject || state.activeSubjectCode)}</a> ·
        ${esc(p.level || "")} · ${esc(p.session || "")} ${esc(p.year || "")} · Variant ${esc(p.variant || "")}
      </p>

      <div class="paper-toolbar">
        <span><strong>Score:</strong> ${score} / ${answered} (${items.length} questions)</span>
        <div style="display:flex;gap:8px;">
          <button id="revealBtn" class="btn-subtle">${state.revealAll ? "Hide Answers" : "Reveal All Answers"}</button>
          <button id="resetBtn" class="btn-subtle">Reset</button>
        </div>
      </div>

      <div class="q-list">${qHtml}</div>
    `;

    $("backSubj").addEventListener("click", (e) => {
      e.preventDefault();
      openSubject(state.activeSubjectCode, state.activeYear);
    });
    $("revealBtn").addEventListener("click", () => {
      state.revealAll = !state.revealAll;
      renderQList();
    });
    $("resetBtn").addEventListener("click", () => {
      state.answers[paperCode] = {};
      state.revealAll = false;
      renderQList();
    });
    $("content").querySelectorAll(".opt").forEach((btn) => {
      btn.addEventListener("click", () => {
        const qn = Number(btn.dataset.q);
        if (state.answers[paperCode][qn]) return;
        state.answers[paperCode][qn] = btn.dataset.opt;
        renderQList();
      });
    });
  };

  renderQList();
}

async function handleFileImport(e) {
  const files = Array.from(e.target.files || []);
  for (const f of files) {
    try {
      const unpacked = await unzipExpack(await f.arrayBuffer());
      state.loadedPacks.set(unpacked.manifest.pack_id, unpacked);
      updateLoadedBadge();
      openSubjectFromPack(unpacked);
    } catch (err) {
      alert(`Failed to import ${f.name}: ${err.message}`);
    }
  }
  e.target.value = "";
}

function openSubjectFromPack(unpacked) {
  const m = unpacked.manifest;
  state.activeSubjectCode = m.subject_code;
  state.activeYear = m.year ?? "all";
  renderSidebar();
  const rows = [...unpacked.papers.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([code, obj]) => {
      const p = obj.paper || {};
      return `<tr>
        <td><a href="#${esc(code)}" data-paper="${esc(code)}"><strong>${esc(code)}</strong></a></td>
        <td>${esc(p.session || "")}</td>
        <td>${esc(p.year || "")}</td>
        <td>${obj.items?.length || 0}</td>
      </tr>`;
    })
    .join("");
  $("content").innerHTML = `
    <h1>${esc(m.subject)}</h1>
    <p class="lead">Imported local pack <code>${esc(m.pack_id)}</code> (${m.paper_count} papers, ${m.question_count} MCQs)</p>
    <table class="wiki-table">
      <thead><tr><th>Paper Code</th><th>Session</th><th>Year</th><th>Questions</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  `;
  $("content").querySelectorAll("[data-paper]").forEach((el) => {
    el.addEventListener("click", (ev) => {
      ev.preventDefault();
      openPaper(el.dataset.paper, unpacked);
    });
  });
}

async function init() {
  if (localStorage.getItem("ex_wiki_theme") === "dark") {
    document.body.classList.add("dark");
  }
  $("themeBtn").addEventListener("click", () => {
    document.body.classList.toggle("dark");
    localStorage.setItem("ex_wiki_theme", document.body.classList.contains("dark") ? "dark" : "light");
  });
  $("menuBtn").addEventListener("click", () => $("sidebar").classList.toggle("open"));
  $("homeLink").addEventListener("click", (e) => { e.preventDefault(); renderHome(); });
  $("navHome").addEventListener("click", (e) => { e.preventDefault(); $("sidebar").classList.remove("open"); renderHome(); });
  $("fileImport").addEventListener("change", handleFileImport);
  $("globalSearch").addEventListener("input", (e) => {
    state.search = e.target.value;
    if (state.activeSubjectCode && !state.activePaperCode) {
      openSubject(state.activeSubjectCode, state.activeYear);
    } else if (!state.activePaperCode) {
      renderHome();
    }
  });

  try {
    const res = await fetch("./packs/catalog.json");
    state.catalog = await res.json();
    renderHome();
  } catch (err) {
    $("content").innerHTML = `<h1>Examable Archive</h1>
      <p class="muted">Could not fetch <code>./packs/catalog.json</code> automatically (expected if opened via <code>file://</code>). Use <strong>Import .expack</strong> above or host on GitHub Pages / any static server.</p>`;
  }
}

init();
