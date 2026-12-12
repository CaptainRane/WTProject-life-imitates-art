/**
 * Life Imitates Art — Webmention Client Interactions
 *  1. One-click real local W3C verification tests on blog posts (/webmention-demo/...)
 *  2. Manual outgoing Webmention sender on /webmentions
 */

// 1. Demo Webmention triggers on /blog/:slug (executes real POST /webmention -> HTTP GET verify -> Microformats2 parse!)
const demoStatus = document.getElementById('wm-demo-status');
document.querySelectorAll('.wm-demo-trigger').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const type = btn.dataset.type;
    const slug = btn.dataset.slug;
    const origin = window.location.origin;
    const source = `${origin}/webmention-demo/${encodeURIComponent(type)}/${encodeURIComponent(slug)}`;
    const target = `${origin}/blog/${encodeURIComponent(slug)}`;

    if (demoStatus) {
      demoStatus.textContent = `POST /webmention wordt verstuurd voor "${type}" (echte HTTP-verificatie van ${source})…`;
    }

    try {
      const res = await fetch('/webmention', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ source, target }).toString(),
      });
      const data = await res.json();
      if (!res.ok) {
        if (demoStatus) demoStatus.textContent = `Geweigerd (HTTP ${res.status}): ${data.error || 'Fout'}`;
        return;
      }
      if (demoStatus) {
        demoStatus.textContent = `HTTP ${res.status} — ${data.message} Pagina wordt ververst…`;
      }
      setTimeout(() => window.location.reload(), 450);
    } catch (err) {
      if (demoStatus) demoStatus.textContent = `Netwerkfout: ${err.message}`;
    }
  });
});

// 2. Manual Outgoing Sender on /webmentions
const sendForm = document.getElementById('wm-send-form');
const sendSource = document.getElementById('wm-send-source');
const sendTarget = document.getElementById('wm-send-target');
const sendResult = document.getElementById('wm-send-result');

sendForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  sendResult.className = 'alert';
  sendResult.textContent = 'Webmention-endpoint ontdekken en verzenden…';

  try {
    const res = await fetch('/api/webmentions/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: sendSource.value.trim(),
        target: sendTarget.value.trim(),
      }),
    });
    const data = await res.json();
    sendResult.className = `alert ${data.ok ? 'alert-success' : 'alert-error'}`;
    sendResult.innerHTML = data.ok
      ? `<strong>Succes!</strong> Endpoint ontdekt via <code>${data.discoveredVia}</code> (<code>${data.endpoint}</code>) — ${data.message}`
      : `<strong>Niet afgeleverd:</strong> ${data.message || data.error}`;
    if (data.ok) {
      setTimeout(() => window.location.reload(), 1400);
    }
  } catch (err) {
    sendResult.className = 'alert alert-error';
    sendResult.textContent = `Fout: ${err.message}`;
  }
});
