/**
 * Life Imitates Art — Interactive SPARQL 1.1 Explorer
 */

const input = document.getElementById('sparql-input');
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

async function executeQuery() {
  const query = input.value.trim();
  if (!query) return;

  statusEl.textContent = 'Query wordt uitgevoerd op Oxigraph RDF Store…';
  errorEl.classList.add('hidden');

  try {
    const res = await fetch('/sparql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.details || data.error || 'Onbekende SPARQL fout');
    }

    lastJson = data;

    if (typeof data.boolean === 'boolean') {
      statusEl.textContent = `ASK resultaat: ${data.boolean} (${data.meta?.elapsedMs ?? 0} ms)`;
      resultsWrap.classList.add('hidden');
      return;
    }

    const vars = data.head?.vars || [];
    const bindings = data.results?.bindings || [];

    statusEl.textContent = `${bindings.length} resultaten gevonden in ${data.meta?.elapsedMs ?? 0} ms.`;

    tableHead.innerHTML = `<tr>${vars.map((v) => `<th>?${escapeHtml(v)}</th>`).join('')}</tr>`;
    tableBody.innerHTML = bindings
      .map((row) => {
        const cells = vars.map((v) => {
          const cell = row[v];
          if (!cell) return '<td class="muted">—</td>';
          if (cell.type === 'uri' && cell.value.startsWith('http')) {
            return `<td class="mono"><a href="${escapeHtml(cell.value)}" target="_blank" rel="noopener">${escapeHtml(cell.value)}</a></td>`;
          }
          if (v === 'id' && (cell.value.startsWith('aic-') || cell.value.startsWith('met-'))) {
            return `<td class="mono"><a href="/paintings/${encodeURIComponent(cell.value)}">${escapeHtml(cell.value)}</a></td>`;
          }
          return `<td>${escapeHtml(cell.value)}</td>`;
        });
        return `<tr>${cells.join('')}</tr>`;
      })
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
    executeQuery();
  });
});

// Auto-run the initial preset query on load
executeQuery();
