/**
 * Life Imitates Art — Fediverse Dashboard Client (/fediverse)
 */

const form = document.getElementById('ap-demo-form');
const btnRun = document.getElementById('ap-run-demo');
const replyAlice = document.getElementById('ap-reply-alice');
const replyBob = document.getElementById('ap-reply-bob');
const resultBox = document.getElementById('ap-demo-result');

form?.addEventListener('submit', async (e) => {
  e.preventDefault();
  btnRun.disabled = true;
  resultBox.className = 'alert';
  resultBox.textContent = '2-Accounts ActivityPub end-to-end test wordt uitgevoerd (RSA-2048 Follow → Accept → 2 Create Notes)…';

  try {
    const res = await fetch('/api/ap/demo/run-2-accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        replyAlice: replyAlice.value.trim(),
        replyBob: replyBob.value.trim(),
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || 'Test mislukt');
    }
    resultBox.className = 'alert alert-success';
    resultBox.innerHTML =
      `<strong>${data.message}</strong><br />` +
      (data.steps || []).map((s) => `• ${s}`).join('<br />');
    setTimeout(() => window.location.reload(), 1200);
  } catch (err) {
    resultBox.className = 'alert alert-error';
    resultBox.textContent = `Fout: ${err.message}`;
    btnRun.disabled = false;
  }
});
