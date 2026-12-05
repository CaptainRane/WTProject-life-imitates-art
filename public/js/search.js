/**
 * Life Imitates Art — Progressive Painting Description Search
 * Queries /api/search live as the user types, updating the narrowing scope funnel,
 * live SPARQL query preview, exact matches, and closest-match suggestions.
 */

const input = document.getElementById('description-input');
const clearBtn = document.getElementById('clear-search');
const facetColor = document.getElementById('facet-color');
const facetPersons = document.getElementById('facet-persons');
const facetPose = document.getElementById('facet-pose');
const facetMuseum = document.getElementById('facet-museum');

const scopeFunnel = document.getElementById('scope-funnel');
const timingEl = document.getElementById('search-timing');
const toggleSparqlBtn = document.getElementById('toggle-sparql');
const sparqlBox = document.getElementById('live-sparql-box');
const sparqlCode = document.getElementById('live-sparql-code');

const resultsHeading = document.getElementById('results-heading');
const resultsGrid = document.getElementById('results-grid');
const closestSection = document.getElementById('closest-section');
const closestGrid = document.getElementById('closest-grid');

let debounceTimer = null;

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderPaintingCard(p, showMatchInfo = false) {
  const museumShort = p.museumSource.includes('Metropolitan') ? 'The Met' : 'AIC';
  const excerpt =
    p.visualDescription.length > 125
      ? `${p.visualDescription.slice(0, 125)}…`
      : p.visualDescription;

  const matchHtml =
    showMatchInfo && p.matchedTokens?.length
      ? `<div class="match-badge">Komt overeen met: ${p.matchedTokens.map((t) => `“${escapeHtml(t)}”`).join(', ')} (${Math.round(p.matchRatio * 100)}%)</div>`
      : '';

  return `
    <article class="painting-card">
      <a href="/paintings/${encodeURIComponent(p.id)}" class="painting-thumb-wrap">
        <img src="${escapeHtml(p.thumb)}" alt="${escapeHtml(p.title)}" loading="lazy" />
        <span class="color-dot" style="background:${escapeHtml(p.colorHex)}" title="Dominante kleur: ${escapeHtml(p.dominantColor)}"></span>
      </a>
      <div class="painting-body">
        <div class="painting-meta-top">
          <span class="tag">${escapeHtml(p.personCount)}</span>
          ${p.poses?.[0] ? `<span class="tag tag-soft">${escapeHtml(p.poses[0])}</span>` : ''}
          <span class="museum-badge">${museumShort}</span>
        </div>
        <h3><a href="/paintings/${encodeURIComponent(p.id)}">${escapeHtml(p.title)}</a></h3>
        <p class="artist-line">${escapeHtml(p.artist)} · ${escapeHtml(p.date)}</p>
        <p class="painting-excerpt">${escapeHtml(excerpt)}</p>
        ${matchHtml}
      </div>
    </article>
  `;
}

async function runLiveSearch() {
  const params = new URLSearchParams();
  if (input.value.trim()) params.set('q', input.value.trim());
  if (facetColor.value) params.set('color', facetColor.value);
  if (facetPersons.value) params.set('personCount', facetPersons.value);
  if (facetPose.value) params.set('pose', facetPose.value);
  if (facetMuseum.value) params.set('museum', facetMuseum.value);
  params.set('limit', '36');

  // Keep URL shareable without reloading
  const urlParams = new URLSearchParams(params);
  urlParams.delete('limit');
  const nextUrl = urlParams.toString() ? `/?${urlParams.toString()}` : '/';
  window.history.replaceState({}, '', nextUrl);

  try {
    const res = await fetch(`/api/search?${params.toString()}`);
    const data = await res.json();

    timingEl.textContent = `${data.elapsedMs} ms`;
    sparqlCode.textContent = data.sparqlQuery;

    // Update progressive narrowing funnel
    let funnelHtml = `<span class="scope-pill total"><strong>${data.totalInGraph}</strong> in RDF Graph</span>`;
    if (data.totalAfterFacets !== data.totalInGraph) {
      funnelHtml += `<span class="scope-arrow">→</span><span class="scope-pill">Filters: <strong>${data.totalAfterFacets}</strong></span>`;
    }
    if (data.narrowingSteps.length > 0) {
      for (const step of data.narrowingSteps) {
        const cls = step.remaining === 0 ? 'scope-pill zero' : 'scope-pill';
        funnelHtml += `<span class="scope-arrow">→</span><span class="${cls}">“${escapeHtml(step.token)}”: <strong>${step.remaining}</strong></span>`;
      }
    } else if (data.totalAfterFacets === data.totalInGraph) {
      funnelHtml += `<span class="scope-hint muted">Typ woorden hierboven om de scope live te verkleinen</span>`;
    }
    scopeFunnel.innerHTML = funnelHtml;

    // Update exact matches
    if (data.tokens.length > 0) {
      resultsHeading.textContent = `Exacte matches (${data.exactCount})`;
    } else {
      resultsHeading.textContent = `Collectie (${data.totalAfterFacets} schilderijen)`;
    }

    if (data.exactMatches.length > 0) {
      resultsGrid.innerHTML = data.exactMatches
        .map((p) => renderPaintingCard(p, data.tokens.length > 0))
        .join('');
    } else {
      resultsGrid.innerHTML = `
        <div class="info-card" style="grid-column: 1 / -1;">
          <h3>Geen schilderij bevat álle trefwoorden tegelijk</h3>
          <p class="muted">
            Geen probleem — bekijk hieronder de schilderijen die er het <strong>dichtst bij aanleunen</strong>,
            of verwijder een te specifiek woord.
          </p>
        </div>
      `;
    }

    // Update closest matches ("dichtst bij aanleunen")
    if (data.closestMatches.length > 0) {
      closestSection.classList.remove('hidden');
      closestGrid.innerHTML = data.closestMatches
        .map((p) => renderPaintingCard(p, true))
        .join('');
    } else {
      closestSection.classList.add('hidden');
      closestGrid.innerHTML = '';
    }
  } catch (err) {
    console.error('Search failed:', err);
  }
}

function scheduleSearch() {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(runLiveSearch, 150);
}

input?.addEventListener('input', scheduleSearch);
facetColor?.addEventListener('change', runLiveSearch);
facetPersons?.addEventListener('change', runLiveSearch);
facetPose?.addEventListener('change', runLiveSearch);
facetMuseum?.addEventListener('change', runLiveSearch);

clearBtn?.addEventListener('click', () => {
  input.value = '';
  facetColor.value = '';
  facetPersons.value = '';
  facetPose.value = '';
  facetMuseum.value = '';
  runLiveSearch();
  input.focus();
});

document.querySelectorAll('.chip-example').forEach((btn) => {
  btn.addEventListener('click', () => {
    input.value = btn.dataset.q || '';
    runLiveSearch();
    input.focus();
  });
});

toggleSparqlBtn?.addEventListener('click', () => {
  const isHidden = sparqlBox.classList.toggle('hidden');
  toggleSparqlBtn.textContent = isHidden ? 'Bekijk live SPARQL query' : 'Verberg live SPARQL query';
});
