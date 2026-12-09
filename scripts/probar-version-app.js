// Versión mínima de la app: ruta pública, lee Configuracion/versionApp, y si
// falta o falla no pide actualizar a nadie. Express de verdad, base en memoria.
//   node scripts/probar-version-app.js
const path = require('path');
const http = require('http');
process.env.AUTH_MODE = (process.env.AUTH_MODE || 'enforce').toLowerCase();

let datos = {};
let falla = false;
let lecturas = 0;
const db = {
  collection: (n) => ({
    doc: (id) => ({
      get: async () => {
        lecturas += 1;
        if (falla) throw new Error('sin conexión');
        const d = (datos[n] || {})[id];
        return { exists: !!d, data: () => d };
      },
    }),
  }),
};
const admin = { auth: () => ({ verifyIdToken: async () => { throw new Error('x'); } }) };
require.cache[path.resolve(__dirname, '../src/firebase.js')] = { exports: { admin, db, bucket: {} }, loaded: true, id: 'f' };

const express = require('express');
const { autenticacion } = require('../src/middlewares/auth');
const V = require('../src/services/versionApp');

const app = express();
app.use(express.json());
app.use('/api', autenticacion);
const r = express.Router();
r.get('/versionApp', V.versionApp);
app.use('/api/usuarios', r);

let fallos = 0;
const ok = (c, m, x) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) { fallos += 1; console.log('   ', JSON.stringify(x)); } };

(async () => {
  const g = [console.log, console.error, console.warn];
  const log = g[0];
  console.error = console.warn = () => {};
  console.log = (...a) => { if (typeof a[0] === 'string' && /^[✔✘ ]/.test(a[0])) log(...a); };
  const srv = http.createServer(app);
  await new Promise((l) => srv.listen(0, '127.0.0.1', l));
  const url = `http://127.0.0.1:${srv.address().port}/api/usuarios/versionApp`;
  const pedir = async () => { const x = await fetch(url); return { status: x.status, data: await x.json(), cache: x.headers.get('cache-control') }; };

  ok(V.versionValida('1.4.15') === '1.4.15' && V.versionValida(' 2.0 ') === '2.0' && V.versionValida('7') === '7', 'versiones válidas');
  ok([null, '', '1.4.x', 'v1.4', '1..4', 1.4, '1.2.3.4.5', '<script>'].every((v) => V.versionValida(v) === null), 'lo demás no es una versión');

  datos = {};
  let x = await pedir();
  ok(x.status === 200 && x.data.android.minima === null && x.data.ios.recomendada === null, 'sin documento: 200 y nada que exigir', x);
  ok(x.data.android.url.includes('com.solvers.app') && x.data.ios.url.includes('id6745827057'), 'trae el enlace de cada tienda', x.data);
  ok(/max-age=300/.test(x.cache || ''), 'el teléfono puede guardarla 5 minutos', x.cache);

  V.reiniciarCacheVersion();
  datos = { Configuracion: { versionApp: { minima_android: '1.4.15', minima_ios: '1.4.14', recomendada_android: '1.4.16', recomendada_ios: 'mal', otro: 'x' } } };
  x = await pedir();
  ok(x.data.android.minima === '1.4.15' && x.data.ios.minima === '1.4.14' && x.data.android.recomendada === '1.4.16' && x.data.ios.recomendada === null, 'lee el documento; un valor mal escrito queda en null', x.data);
  ok(!('otro' in x.data) && Object.keys(x.data).sort().join() === 'android,ios', 'solo devuelve lo previsto', Object.keys(x.data));

  const antes = lecturas;
  datos.Configuracion.versionApp.minima_android = '9.9.9';
  x = await pedir();
  ok(lecturas === antes && x.data.android.minima === '1.4.15', 'durante 5 minutos no vuelve a leer la base', { lecturas, antes });

  V.reiniciarCacheVersion();
  falla = true;
  x = await pedir();
  ok(x.status === 200 && x.data.android.minima === null, 'si la base falla y no había nada: 200 y no exige nada', x);
  falla = false;

  // Una mínima activa, la caché vence y la base falla: no se sigue exigiendo.
  V.reiniciarCacheVersion();
  datos = { Configuracion: { versionApp: { minima_android: '1.4.20' } } };
  x = await pedir();
  ok(x.data.android.minima === '1.4.20', 'mínima activa', x.data);
  V.reiniciarCacheVersion();
  falla = true;
  x = await pedir();
  ok(x.status === 200 && x.data.android.minima === null && /no-store/.test(x.cache || ''), 'vencida la caché y con la base caída: no exige nada y no se guarda', x);
  const n = lecturas;
  x = await pedir();
  ok(lecturas === n + 1, 'tras un fallo, la siguiente petición vuelve a intentar leer', { lecturas, n });
  falla = false;
  x = await pedir();
  ok(x.data.android.minima === '1.4.20', 'al recuperarse, vuelve la configuración', x.data);

  for (const quien of [undefined, 'Bearer basura']) {
    const y = await fetch(url, { headers: quien ? { Authorization: quien } : {} });
    ok(y.status === 200, `pública: ${quien ? 'con sesión inválida' : 'sin sesión'} responde 200`, y.status);
  }

  srv.close();
  [console.log, console.error, console.warn] = g;
  console.log(fallos ? `\n${fallos} fallo(s)` : '\nTodo bien');
  process.exit(fallos ? 1 : 0);
})();
