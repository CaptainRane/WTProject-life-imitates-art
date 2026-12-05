/**
 * Life Imitates Art — Progressive Multilingual Search (Wikidata + pose-dataset.ttl)
 */

const input = document.getElementById('description-input');
const clearBtn = document.getElementById('clear-search');
const facetPose = document.getElementById('facet-pose');
const facetGroup = document.getElementById('facet-group');
const facetCollection = document.getElementById('facet-collection');
const facetCurated = document.getElementById('facet-curated');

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
  const poseTags = (p.poses || [])
    .slice(0, 2)
    .map((po) => `<span class="tag tag-soft">${escapeHtml(po.labelNl || po.id)}</span>`)
    .join('');

  const groupTag = p.groupSize
    ? `<span class="tag">${escapeHtml(p.groupSize.labelNl || p.groupSize.id)}</span>`
    : '';

  let excerpt = '';
  if (p.poseNote) {
    excerpt = p.poseNote;
  } else if (p.depicts?.length) {
    const names = p.depicts.slice(0, 6).map((d) => d.label).join(', ');
    excerpt = `Beeldt af: ${names}${p.depicts.length > 6 ? '…' : ''}`;
  } else {
    excerpt = p.description || '';
  }

  const matchHtml =
    showMatchInfo && p.matchedTokens?.length
      ? `<div class="match-badge">Komt overeen met: ${p.matchedTokens.map((t) => `“${escapeHtml(t)}”`).join(', ')} (${Math.round(p.matchRatio * 100)}%)</div>`
      : '';

  return `
    <article class="painting-card ${p.isCurated ? 'card-curated' : ''}">
      <a href="/paintings/${encodeURIComponent(p.id)}" class="painting-thumb-wrap">
        <img src="${escapeHtml(p.thumb)}" alt="${escapeHtml(p.title)}" loading="lazy" />
        ${p.isCurated ? '<span class="curated-badge">Pose-dataset</span>' : ''}
      </a>
      <div class="painting-body">
        <div class="painting-meta-top">
          ${groupTag}
          ${poseTags}
          <span class="museum-badge mono">${escapeHtml(p.id)}</span>
        </div>
        <h3><a href="/paintings/${encodeURIComponent(p.id)}">${escapeHtml(p.title)}</a></h3>
        <p class="artist-line">${escapeHtml(p.artist)} · ${escapeHtml(p.year)}</p>
        <p class="painting-excerpt">${escapeHtml(excerpt)}</p>
        ${matchHtml}
      </div>
    </article>
  `;
}

async function runLiveSearch() {
  const params = new URLSearchParams();
  if (input.value.trim()) params.set('q', input.value.trim());
  if (facetPose.value) params.set('pose', facetPose.value);
  if (facetGroup.value) params.set('groupSize', facetGroup.value);
  if (facetCollection.value) params.set('collection', facetCollection.value);
  if (facetCurated.checked) params.set('curated', '1');
  params.set('limit', '36');

  const urlParams = new URLSearchParams(params);
  urlParams.delete('limit');
  const nextUrl = urlParams.toString() ? `/?${urlParams.toString()}` : '/';
  window.history.replaceState({}, '', nextUrl);

  try {
    const res = await fetch(`/api/search?${params.toString()}`);
    const data = await res.json();

    timingEl.textContent = `${data.elapsedMs} ms`;
    sparqlCode.textContent = data.sparqlQuery;

    // Narrowing funnel
    let funnelHtml = `<span class="scope-pill total"><strong>${data.totalInGraph}</strong> in Wikidata-graaf</span>`;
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

    resultsHeading.textContent =
      data.tokens.length > 0
        ? `Exacte matches (${data.exactCount})`
        : `Collectie (${data.totalAfterFacets} schilderijen)`;

    if (data.exactMatches.length > 0) {
      resultsGrid.innerHTML = data.exactMatches
        .map((p) => renderPaintingCard(p, data.tokens.length > 0))
        .join('');
    } else {
      resultsGrid.innerHTML = `
        <div class="info-card" style="grid-column: 1 / -1;">
          <h3>Geen schilderij bevat álle trefwoorden tegelijk</h3>
          <p class="muted">
            Bekijk hieronder de schilderijen die er het <strong>dichtst bij aanleunen</strong>,
            of verwijder een te specifiek woord.
          </p>
        </div>
      `;
    }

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
facetPose?.addEventListener('change', runLiveSearch);
facetGroup?.addEventListener('change', runLiveSearch);
facetCollection?.addEventListener('change', runLiveSearch);
facetCurated?.addEventListener('change', runLiveSearch);

clearBtn?.addEventListener('click', () => {
  input.value = '';
  facetPose.value = '';
  facetGroup.value = '';
  facetCollection.value = '';
  facetCurated.checked = false;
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
  toggleSparqlBtn.textContent = isHidden ? 'Bekijk SPARQL query' : 'Verberg SPARQL query';
});
