// TAHFIDZ SMART REPORT - server multi-sekolah. Node 22.13+ (disarankan 24), tanpa npm install.
// Jalankan: SUPER_KEY="kunci-panjang-rahasia" node server.mjs
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
const PORT = +process.env.PORT || 3000, SUPER = process.env.SUPER_KEY || '';
const ROOT = path.dirname(new URL(import.meta.url).pathname), DATA = process.env.DATA_DIR || path.join(ROOT, 'data'), PUB = path.join(ROOT, 'public');
fs.mkdirSync(path.join(DATA, 'backup'), { recursive: true });
const db = new DatabaseSync(path.join(DATA, 'tahfidz.db'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS sekolah(id INTEGER PRIMARY KEY,kode TEXT UNIQUE,nama TEXT,aktif_sampai TEXT,status TEXT DEFAULT 'aktif',data TEXT);
CREATE TABLE IF NOT EXISTS akun(id INTEGER PRIMARY KEY,sekolah INTEGER,u TEXT,salt TEXT,h TEXT,role TEXT,sid TEXT DEFAULT '',nama TEXT DEFAULT '',UNIQUE(sekolah,u));
CREATE TABLE IF NOT EXISTS sesi(t TEXT PRIMARY KEY,sekolah INTEGER,u TEXT,role TEXT,sid TEXT,nama TEXT,exp INTEGER);
CREATE TABLE IF NOT EXISTS skor(sekolah INTEGER,sesi TEXT,pid TEXT,juri INTEGER,k REAL,t REAL,m REAL,cat TEXT DEFAULT '',ts INTEGER,PRIMARY KEY(sekolah,sesi,pid,juri));`);
const q = (s, ...a) => db.prepare(s).all(...a), q1 = (s, ...a) => db.prepare(s).get(...a), run = (s, ...a) => db.prepare(s).run(...a);
const today = () => new Date().toISOString().slice(0, 10);
const hash = (p, salt) => crypto.scryptSync(p, salt, 32).toString('hex');
const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length == y.length && crypto.timingSafeEqual(x, y); };
const addM = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCMonth(t.getUTCMonth() + n); return t.toISOString().slice(0, 10); };

function setUser(sk, x) {
  const u = String(x.u || '').trim().toLowerCase(); if (!u) throw 'Username kosong';
  const o = q1('SELECT * FROM akun WHERE sekolah=? AND u=?', sk, u);
  if (x.p && String(x.p).length < 6) throw 'Password minimal 6 karakter';
  if (!o && !x.p) throw 'Password wajib untuk akun baru';
  const role = x.role || (o && o.role) || 'siswa'; if (!['admin', 'guru', 'siswa', 'wali', 'juri'].includes(role)) throw 'Peran tidak valid';
  const salt = x.p ? crypto.randomBytes(16).toString('hex') : o.salt, h = x.p ? hash(String(x.p), salt) : o.h;
  const sid = x.sid ?? (o ? o.sid : ''), nama = x.nama ?? (o ? o.nama : '');
  if (o) run('UPDATE akun SET salt=?,h=?,role=?,sid=?,nama=? WHERE id=?', salt, h, role, sid, nama, o.id);
  else run('INSERT INTO akun(sekolah,u,salt,h,role,sid,nama) VALUES(?,?,?,?,?,?,?)', sk, u, salt, h, role, sid, nama);
}
function school(k) {
  const s = q1('SELECT * FROM sekolah WHERE kode=?', String(k || '').trim().toLowerCase());
  if (!s) return { error: 'Kode sekolah tidak ditemukan' };
  if (s.status != 'aktif') return { error: 'Layanan sekolah ini dinonaktifkan. Hubungi penyedia layanan.' };
  if (s.aktif_sampai < today()) return { error: 'Masa langganan berakhir (' + s.aktif_sampai + '). Hubungi penyedia layanan.' };
  return s;
}
const fails = new Map();
function login(s, b) {
  const u = String(b.u || '').trim().toLowerCase(), k = s.id + ':' + u, f = fails.get(k) || { n: 0, t: 0 };
  if (f.n >= 5 && Date.now() < f.t) return { error: 'Terlalu banyak percobaan. Coba lagi 5 menit lagi.' };
  const x = q1('SELECT * FROM akun WHERE sekolah=? AND u=?', s.id, u);
  if (!x || !same(x.h, hash(String(b.p || ''), x.salt))) { fails.set(k, { n: f.n + 1, t: Date.now() + 3e5 }); return { error: 'Username atau password salah' }; }
  fails.delete(k);
  const t = crypto.randomBytes(32).toString('hex');
  run('INSERT INTO sesi VALUES(?,?,?,?,?,?,?)', t, s.id, x.u, x.role, x.sid, x.nama, Date.now() + 216e5);
  return { t, role: x.role, sid: x.sid, nama: x.nama || x.u, u: x.u };
}
const sess = (t, sk) => {
  const r = t && q1('SELECT * FROM sesi WHERE t=?', String(t)); if (!r) return null;
  if (r.exp < Date.now()) { run('DELETE FROM sesi WHERE t=?', r.t); return null; }
  return r.sekolah == sk ? r : null;
};
// Siswa/wali hanya menerima data anaknya (wali boleh beberapa anak: id dipisah koma); peringkat dihitung di server.
function view(s, ss) {
  const d = JSON.parse(s.data || 'null'); if (d && ss.role == 'juri') { // juri hanya menerima sesi yang ditugaskan dan nama peserta
    const sesi = ((d.d && d.d.ujian) || []).filter(x => (x.juri || []).some(j => j.user == ss.u)), ids = new Set();
    sesi.forEach(x => (x.peserta || []).forEach(p => ids.add(p.santri)));
    return { L: d.L, pw: d.pw, santri: (d.santri || []).filter(x => ids.has(x.id)).map(x => ({ id: x.id, nama: x.nama, kelas: x.kelas })), nilai: {}, d: { ujian: sesi } };
  }
  if (!d || !['siswa', 'wali'].includes(ss.role)) return d;
  const ids = String(ss.sid || '').split(',').filter(Boolean), nil = d.nilai || {}, mine = (d.santri || []).filter(x => ids.includes(x.id));
  if (!mine.length) return { L: d.L, kg: d.kg, ks: d.ks, w: d.w, santri: [], nilai: {}, d: {} };
  const W = d.w || [1, 1, 1], has = v => v !== '' && v != null && !isNaN(v);
  const na = r => { let a = 0, t = 0; (r || []).forEach((v, i) => { if (has(v)) { a += +v * W[i]; t += W[i]; } }); return t ? a / t : null; };
  const jav = k => { const v = (nil[k] || []).map(na).filter(x => x != null); return v.length ? v.reduce((x, y) => x + y, 0) : null; }; // jumlah nilai akhir (bukan rata-rata)
  const JR = [2, 1, 2, 2, 1, 2, 2, 2, 2, 2, 3, 2, 3, 2, 2, 3, 2, 3, 3, 3, 5, 4, 4, 3, 5, 6, 7, 9, 11, 37]; // jumlah bagian per juz
  const haf = id => { let e = 0, s = 0; for (let k = 1; k <= 30; k++) { let c = 0; (nil[id + '|' + k] || []).forEach(r => { if (r && r.some(has)) c++; }); if (c) { e += c / JR[k - 1]; s += c; } } return { e, s }; };
  const hrank = {};
  mine.forEach(me => {
    const m = haf(me.id); if (!m.s) return;
    const p = d.santri.filter(x => x.kelas == me.kelas).map(x => haf(x.id)).filter(h => h.s > 0);
    hrank[me.id] = { r: 1 + p.filter(h => h.e > m.e + 1e-9 || (Math.abs(h.e - m.e) < 1e-9 && h.s > m.s)).length, n: p.length, j: m.e, s: m.s };
  });
  const rank = {}, nilai = {};
  mine.forEach(me => {
    const kls = d.santri.filter(x => x.kelas == me.kelas);
    Object.keys(nil).forEach(k => {
      if (k.indexOf(me.id + '|') != 0) return; nilai[k] = nil[k];
      const j = k.split('|')[1], m = jav(k); if (m == null) return;
      const p = kls.map(x => jav(x.id + '|' + j)).filter(x => x != null); rank[me.id + '|' + j] = [1 + p.filter(x => x > m + 1e-9).length, p.length];
    });
  });
  const dd = {};
  Object.keys(d.d || {}).forEach(c => {
    if (['setoran', 'murojaah', 'tasmi', 'absensi', 'target'].includes(c)) dd[c] = d.d[c].filter(r => ids.includes(r.santri));
    else if (c == 'pengajar' || c == 'kelas') dd[c] = d.d[c];
  });
  return { L: d.L, kg: d.kg, ks: d.ks, w: d.w, santri: mine, nilai, d: dd, rank, hrank };
}
function act(b) {
  if (b.a == 'brand') { // nama dan logo madrasah untuk halaman login (tanpa data siswa)
    const r = q1('SELECT nama,data FROM sekolah WHERE kode=?', String(b.s || '').trim().toLowerCase()); if (!r) return {};
    const d = JSON.parse(r.data || 'null'), L = (d && d.L) || {}; return { nama: L.nama || r.nama, logo: L.logo || '' };
  }
  const s = school(b.s); if (s.error) return s;
  if (b.a == 'status') return { setup: false };
  if (b.a == 'login') return login(s, b);
  const ss = sess(b.t, s.id); if (!ss) return { error: 'Sesi habis, silakan login lagi' };
  if (b.a == 'get') return { data: view(s, ss), nama: s.nama };
  if (b.a == 'chpass') { // semua peran boleh mengganti password sendiri
    const x = q1('SELECT * FROM akun WHERE sekolah=? AND u=?', s.id, ss.u);
    if (!x || !same(x.h, hash(String(b.o || ''), x.salt))) return { error: 'Password lama salah' };
    setUser(s.id, { u: ss.u, p: b.n }); return { ok: true };
  }
  if (b.a == 'ujian_skor' || b.a == 'ujian_nilai' || b.a == 'ujian_hapus') {
    if (['siswa', 'wali'].includes(ss.role)) return { error: 'Tidak diizinkan' };
    const dd = JSON.parse(s.data || 'null'), se = ((dd && dd.d && dd.d.ujian) || []).find(x => x.id == b.sesi), sesi = String(b.sesi || '');
    if (b.a == 'ujian_hapus') {
      if (!['admin', 'guru'].includes(ss.role)) return { error: 'Tidak diizinkan' };
      if (b.pid) run('DELETE FROM skor WHERE sekolah=? AND sesi=? AND pid=? AND juri=?', s.id, sesi, String(b.pid), +b.juri || 0);
      else run('DELETE FROM skor WHERE sekolah=? AND sesi=?', s.id, sesi);
      return { ok: true };
    }
    if (!se) return b.a == 'ujian_skor' ? { skor: [] } : { error: 'Sesi tidak ditemukan. Tunggu sebentar lalu coba lagi.' };
    const mine = (se.juri || []).map((j, i) => (j.user == ss.u ? i + 1 : 0)).filter(Boolean);
    if (b.a == 'ujian_skor') {
      let rows = q('SELECT pid,juri,k,t,m,cat FROM skor WHERE sekolah=? AND sesi=?', s.id, sesi);
      if (ss.role == 'juri') rows = rows.filter(r => mine.includes(r.juri));
      return { skor: rows };
    }
    const jr = +b.juri; if (!(jr >= 1 && jr <= se.nj)) return { error: 'Juri tidak valid' };
    if (ss.role == 'juri' && !mine.includes(jr)) return { error: 'Anda bukan juri ini' };
    if (!(se.peserta || []).some(p => p.id == b.pid)) return { error: 'Peserta tidak ada di sesi ini' };
    const v = [b.k, b.tj, b.m].map(x => +x); if (v.some(x => !(x >= 0 && x <= 100))) return { error: 'Nilai harus 0 sampai 100' };
    run('INSERT OR REPLACE INTO skor(sekolah,sesi,pid,juri,k,t,m,cat,ts) VALUES(?,?,?,?,?,?,?,?,?)', s.id, sesi, String(b.pid), jr, v[0], v[1], v[2], String(b.cat || '').slice(0, 500), Date.now());
    return { ok: true };
  }
  if (['siswa', 'wali', 'juri'].includes(ss.role)) return { error: 'Tidak diizinkan' };
  if (b.a == 'save') { run('UPDATE sekolah SET data=? WHERE id=?', JSON.stringify(b.data), s.id); return { ok: true }; }
  if (ss.role != 'admin') return { error: 'Hanya admin yang boleh' };
  if (b.a == 'users') return { users: q('SELECT u,role,sid,nama FROM akun WHERE sekolah=?', s.id) };
  if (b.a == 'setuser') { b.users.forEach(x => setUser(s.id, x)); return { ok: true }; }
  if (b.a == 'deluser') {
    if (String(b.u).toLowerCase() == ss.u.toLowerCase()) return { error: 'Tidak bisa menghapus akun sendiri' };
    run('DELETE FROM akun WHERE sekolah=? AND u=?', s.id, String(b.u).toLowerCase()); return { ok: true };
  }
  return { error: 'Aksi tidak dikenal' };
}
function sup(b) {
  const a = b.a;
  if (a == 'list') return { sekolah: q('SELECT s.kode,s.nama,s.aktif_sampai,s.status,(SELECT COUNT(*) FROM akun WHERE sekolah=s.id) akun FROM sekolah s ORDER BY s.id') };
  if (a == 'add') {
    const kode = String(b.kode || '').trim().toLowerCase();
    if (!/^[a-z0-9-]{3,30}$/.test(kode)) throw 'Kode: 3-30 karakter, huruf kecil/angka/strip';
    if (q1('SELECT 1 x FROM sekolah WHERE kode=?', kode)) throw 'Kode sudah dipakai';
    const r = run('INSERT INTO sekolah(kode,nama,aktif_sampai) VALUES(?,?,?)', kode, b.nama || kode, addM(today(), +b.bulan || 1));
    try { setUser(Number(r.lastInsertRowid), { u: b.u, p: b.p, role: 'admin', nama: 'Admin' }); }
    catch (e) { run('DELETE FROM sekolah WHERE kode=?', kode); throw e; }
    return { ok: true };
  }
  const s = q1('SELECT * FROM sekolah WHERE kode=?', b.kode); if (!s) throw 'Sekolah tidak ada';
  if (a == 'extend') { run('UPDATE sekolah SET aktif_sampai=? WHERE id=?', addM(s.aktif_sampai > today() ? s.aktif_sampai : today(), +b.bulan || 12), s.id); return { ok: true }; }
  if (a == 'status') { run('UPDATE sekolah SET status=? WHERE id=?', b.status == 'aktif' ? 'aktif' : 'nonaktif', s.id); return { ok: true }; }
  if (a == 'resetadmin') { setUser(s.id, { u: b.u, p: b.p, role: 'admin' }); return { ok: true }; }
  throw 'Aksi tidak dikenal';
}
// Backup harian otomatis (simpan 14 terakhir). Salin juga folder data/backup ke luar HP.
const bk = () => {
  const dir = path.join(DATA, 'backup'), f = path.join(dir, today() + '.db');
  if (!fs.existsSync(f)) db.exec(`VACUUM INTO '${f}'`);
  fs.readdirSync(dir).sort().slice(0, -14).forEach(x => fs.unlinkSync(path.join(dir, x)));
  run('DELETE FROM sesi WHERE exp<?', Date.now());
};
bk(); setInterval(bk, 36e5);

http.createServer((req, res) => {
  const send = (c, o, t = 'application/json') => { res.writeHead(c, { 'Content-Type': t + '; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' }); res.end(typeof o == 'string' || Buffer.isBuffer(o) ? o : JSON.stringify(o)); };
  const url = req.url.split('?')[0];
  if (req.method == 'GET') {
    if (url == '/' || url == '/index.html') return send(200, fs.readFileSync(path.join(PUB, 'index.html')), 'text/html');
    if (url == '/super') return send(200, fs.readFileSync(path.join(PUB, 'super.html')), 'text/html');
    return send(404, { error: 'Tidak ditemukan' });
  }
  if (req.method != 'POST' || !['/api', '/super'].includes(url)) return send(405, { error: 'Metode tidak didukung' });
  const body = []; let n = 0;
  req.on('data', c => { n += c.length; if (n > 25e6) req.destroy(); else body.push(c); });
  req.on('end', () => {
    try {
      const b = JSON.parse(Buffer.concat(body).toString() || '{}');
      if (url == '/super') {
        if (!SUPER || !same(String(req.headers['x-super-key'] || ''), SUPER)) return send(401, { error: 'Kunci salah' });
        return send(200, sup(b));
      }
      send(200, act(b));
    } catch (e) { send(200, { error: typeof e == 'string' ? e : 'Terjadi kesalahan di server' }); }
  });
}).listen(PORT, '0.0.0.0', () => console.log('Server siap di port ' + PORT + (SUPER ? '' : ' (PERINGATAN: SUPER_KEY belum diisi, panel layanan nonaktif)')));
