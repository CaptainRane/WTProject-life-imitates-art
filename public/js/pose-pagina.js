// De pagina van een bewaarde pose: de knop om de link te kopiëren.
for (const knop of document.querySelectorAll('[data-kopieer]')) {
  knop.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(knop.dataset.kopieer);
      knop.textContent = 'Gekopieerd';
    } catch {
      prompt('Kopieer deze link:', knop.dataset.kopieer);
    }
  });
}
