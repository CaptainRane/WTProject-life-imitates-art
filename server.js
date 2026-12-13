// Een kleine webserver: de site zelf is gewoon HTML, CSS en JavaScript in public/.
// Een server is nodig omdat browsers de webcam niet toelaten op file://-pagina's.
import express from 'express';

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.static('public', { extensions: ['html'], maxAge: '1h' }));

app.use((req, res) => res.status(404).sendFile('404.html', { root: 'public' }));

app.listen(PORT, () => console.log(`Life Imitates Art draait op http://localhost:${PORT}`));
