/**
 * Life Imitates Art — Interactive Comunica SPARQL 1.1 Explorer
 */

const input = document.getElementById('sparql-input');
const modeSelect = document.getElementById('sparql-mode');
const runBtn = document.getElementById('run-sparql');
const copyBtn = document.getElementById('copy-json');
const statusEl = document.getElementById('sparql-status');
const errorEl = document.getElementById('sparql-error');
const resultsWrap = document.getElementById('sparql-results-wrap');
const tableHead = document.querySelector('#sparql-results-table thead');
const tableBody = document.querySelector('#sparql-results-table tbody');

let lastJson = null;

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderCell(varName, cell) {
  if (!cell) return '<td class="muted">—</td>';
  if (cell.type === 'uri' && cell.value.startsWith('http')) {
    const qMatch = cell.value.match(/^http:\/\/www\.wikidata\.org\/entity\/(Q\d+)$/);
    if (qMatch && (varName === 'painting' || varName === 'p')) {
      return `<td class="mono"><a href="/paintings/${qMatch[1]}">wd:${qMatch[1]}</a> <a href="${escapeHtml(cell.value)}" target="_blank" rel="noopener" class="muted">↗</a></td>`;
    }
    const shortLabel = cell.value
      .replace('http://www.wikidata.org/entity/', 'wd:')
      .replace('http://lifeimitatesart.local/vocab#', 'lia:');
    return `<td class="mono"><a href="${escapeHtml(cell.value)}" target="_blank" rel="noopener">${escapeHtml(shortLabel)}</a></td>`;
  }
  return `<td>${escapeHtml(cell.value)}</td>`;
}

async function executeQuery() {
  const query = input.value.trim();
  const mode = modeSelect?.value || 'local';
  if (!query) return;

  statusEl.textContent =
    mode === 'local'
      ? 'Comunica voert gefedereerde query uit (Wikidata snapshot + pose-dataset.ttl)…'
      : mode === 'wikidata'
        ? 'Comunica bevraagt LIVE https://query.wikidata.org/sparql + pose-dataset.ttl (kan enkele seconden duren)…'
        : 'Comunica bevraagt LIVE Design Museum Gent (https://stad.gent/sparql)…';

  errorEl.classList.add('hidden');

  try {
    const res = await fetch('/sparql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, mode }),
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.details || data.error || 'Onbekende SPARQL fout');
    }

    lastJson = data;

    if (typeof data.boolean === 'boolean') {
      statusEl.textContent = `ASK resultaat: ${data.boolean} (${data.meta?.elapsedMs ?? 0} ms · mode=${mode})`;
      resultsWrap.classList.add('hidden');
      return;
    }

    if (data.type === 'graph') {
      statusEl.textContent = `${data.count} triples geconstrueerd in ${data.elapsedMs ?? 0} ms (mode=${mode}).`;
      tableHead.innerHTML = '<tr><th>Subject</th><th>Predicate</th><th>Object</th></tr>';
      tableBody.innerHTML = (data.triples || [])
        .map(
          (t) =>
            `<tr><td class="mono">${escapeHtml(t.subject)}</td><td class="mono">${escapeHtml(t.predicate)}</td><td>${escapeHtml(t.object)}</td></tr>`
        )
        .join('');
      resultsWrap.classList.remove('hidden');
      return;
    }

    const vars = data.head?.vars || [];
    const bindings = data.results?.bindings || [];

    statusEl.textContent = `${bindings.length} resultaten gevonden via Comunica in ${data.meta?.elapsedMs ?? 0} ms (mode=${mode}).`;

    tableHead.innerHTML = `<tr>${vars.map((v) => `<th>?${escapeHtml(v)}</th>`).join('')}</tr>`;
    tableBody.innerHTML = bindings
      .map((row) => `<tr>${vars.map((v) => renderCell(v, row[v])).join('')}</tr>`)
      .join('');

    resultsWrap.classList.remove('hidden');
  } catch (err) {
    errorEl.textContent = `Fout: ${err.message}`;
    errorEl.classList.remove('hidden');
    resultsWrap.classList.add('hidden');
    statusEl.textContent = 'Query mislukt.';
  }
}

runBtn?.addEventListener('click', executeQuery);

input?.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    executeQuery();
  }
});

copyBtn?.addEventListener('click', () => {
  if (!lastJson) return;
  navigator.clipboard.writeText(JSON.stringify(lastJson, null, 2));
  copyBtn.textContent = 'Gekopieerd!';
  setTimeout(() => {
    copyBtn.textContent = 'Kopieer JSON';
  }, 1500);
});

document.querySelectorAll('.preset-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.preset-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    input.value = btn.dataset.query || '';
    if (modeSelect && btn.dataset.mode) {
      modeSelect.value = btn.dataset.mode;
    }
    executeQuery();
  });
});

// Auto-run initial local federated preset on load
executeQuery();
