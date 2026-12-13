// Hoe vaak mag een bezoeker iets doen? We onthouden het per IP-adres, alleen in het geheugen.
export function limiet({ aantal, minuten }) {
  const keren = new Map();
  const venster = minuten * 60_000;
  return (req, res, next) => {
    const nu = Date.now();
    const recent = (keren.get(req.ip) ?? []).filter((t) => nu - t < venster);
    if (recent.length >= aantal) {
      res.set('Retry-After', String(Math.ceil((venster - (nu - recent[0])) / 1000)));
      return res.status(429).json({ fout: `Even wachten: dit kan maximaal ${aantal} keer per ${minuten} minuten.` });
    }
    recent.push(nu);
    keren.set(req.ip, recent);
    if (keren.size > 5000) for (const [ip, t] of keren) if (nu - t.at(-1) > venster) keren.delete(ip);
    next();
  };
}
