// api/drive.js — Subidas a Google Drive a través del servidor (los usuarios no necesitan cuenta de Google)
//
// Variables de entorno en Vercel:
//   SUPABASE_URL                (opcional, por defecto el proyecto de Novolt)
//   SUPABASE_ANON_KEY           (opcional, por defecto la clave pública de Novolt)
//   SUPABASE_SERVICE_ROLE_KEY   (obligatoria — Supabase > Project Settings > API > service_role)
//   GOOGLE_CLIENT_ID            (opcional, por defecto el de Novolt)
//   GOOGLE_CLIENT_SECRET        (obligatoria — Google Cloud > Credenciales > tu cliente OAuth)
//   DRIVE_ROOT_FOLDER_ID        (opcional, por defecto la carpeta raíz de Novolt)
//
// Tabla necesaria en Supabase (solo la usa el servidor):
//   create table if not exists novolt_config (key text primary key, value text, updated_at timestamptz default now());
//   alter table novolt_config enable row level security;

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://tkwbjgklfanfowvyhmuq.supabase.co';
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRrd2JqZ2tsZmFuZm93dnlobXVxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTAxMTc2NDUsImV4cCI6MjEwNTY5MzY0NX0.F5AEdZQMg_R8AF5QXDQ8-Lg6MOKiBVb8M8gG7Hmb_rE';
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '37576911398-sp6p7551evu8rqdvac8kjjijrr4isfdk.apps.googleusercontent.com';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const ROOT_FOLDER_DEFAULT = process.env.DRIVE_ROOT_FOLDER_ID || '1LEzGJKbNlaojt27vfnFJ0tfTG0mPBhv9';
const DRIVE = 'https://www.googleapis.com/drive/v3';

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

// ---------- Supabase ----------
async function usuarioDesdeToken(req) {
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
    if (!token) throw new HttpError(401, 'Sin sesión');
    const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` } });
    if (!r.ok) throw new HttpError(401, 'Sesión inválida');
    const user = await r.json();
    const perfil = (await sb(`perfiles?id=eq.${user.id}&select=rol,nombre`))[0];
    if (!perfil) throw new HttpError(403, 'Usuario sin perfil');
    return { id: user.id, email: user.email, rol: perfil.rol, nombre: perfil.nombre };
}

async function sb(path, opts = {}) {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
        ...opts,
        headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=representation', ...(opts.headers || {}) }
    });
    const txt = await r.text();
    if (!r.ok) throw new HttpError(500, `Supabase: ${txt}`);
    return txt ? JSON.parse(txt) : null;
}

async function getConfig(key) {
    const rows = await sb(`novolt_config?key=eq.${encodeURIComponent(key)}&select=value`);
    return rows[0]?.value || null;
}
async function setConfig(key, value) {
    await sb('novolt_config', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ key, value, updated_at: new Date().toISOString() }) });
}

async function proyectoAccesible(user, proyectoId) {
    const p = (await sb(`proyectos?id=eq.${Number(proyectoId)}&select=id,cliente,nombre_proyecto,drive_folder_id`))[0];
    if (!p) throw new HttpError(404, 'Proyecto no encontrado');
    if (user.rol !== 'admin' && user.rol !== p.cliente) throw new HttpError(403, 'Sin acceso a este proyecto');
    return p;
}

// ---------- Google ----------
let tokenCache = { token: null, exp: 0 };
async function googleAccessToken() {
    if (tokenCache.token && Date.now() < tokenCache.exp) return tokenCache.token;
    const refresh = await getConfig('google_refresh_token');
    if (!refresh) throw new HttpError(409, 'Drive del servidor no conectado');
    const r = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: GOOGLE_CLIENT_ID, client_secret: GOOGLE_CLIENT_SECRET, refresh_token: refresh, grant_type: 'refresh_token' })
    });
    const j = await r.json();
    if (!r.ok) throw new HttpError(502, `Google rechazó el acceso (${j.error || r.status}). Vuelve a conectar Drive.`);
    tokenCache = { token: j.access_token, exp: Date.now() + (j.expires_in - 120) * 1000 };
    return j.access_token;
}

async function g(path, opts = {}) {
    const token = await googleAccessToken();
    const r = await fetch(path.startsWith('http') ? path : `${DRIVE}${path}`, {
        ...opts, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(opts.headers || {}) }
    });
    if (!r.ok) { const t = await r.text(); const e = new HttpError(r.status === 404 ? 404 : 502, `Drive: ${t}`); e.googleStatus = r.status; throw e; }
    return r;
}

const escQ = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const sanitizar = (n) => String(n || '').replace(/[\\/:*?"<>|]/g, '_').trim();

async function carpetaRaiz() {
    return (await getConfig('drive_root_folder_id')) || ROOT_FOLDER_DEFAULT;
}

async function crearCarpeta(nombre, parent) {
    const r = await g('/files?supportsAllDrives=true&fields=id', { method: 'POST', body: JSON.stringify({ name: nombre, mimeType: 'application/vnd.google-apps.folder', parents: [parent] }) });
    return (await r.json()).id;
}

async function carpetaProyecto(p) {
    if (p.drive_folder_id) return p.drive_folder_id;
    const base = sanitizar(p.nombre_proyecto || `Proyecto ${p.cliente}`).substring(0, 80);
    let root = await carpetaRaiz();
    let existentes = [];
    try {
        const q = `name contains '${escQ(base)}' and '${root}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`;
        const r = await g(`/files?q=${encodeURIComponent(q)}&fields=files(id,name)&supportsAllDrives=true&includeItemsFromAllDrives=true&pageSize=100`);
        existentes = (await r.json()).files || [];
    } catch (e) {
        if (e.googleStatus !== 404) throw e;
    }
    let n = 1;
    existentes.forEach(f => {
        const m = f.name.match(/\((\d+)\)\s*$/);
        if (m) n = Math.max(n, parseInt(m[1], 10) + 1);
        else if (f.name === base) n = Math.max(n, 2);
    });
    const nombre = n === 1 ? base : `${base} (${n})`;
    let id;
    try {
        id = await crearCarpeta(nombre, root);
    } catch (e) {
        if (e.googleStatus !== 404) throw e;
        // Sin acceso a la carpeta raíz configurada: creamos una propia en el Drive conectado
        root = await crearCarpeta('Novolt · Proyectos', 'root');
        await setConfig('drive_root_folder_id', root);
        id = await crearCarpeta(nombre, root);
    }
    await sb(`proyectos?id=eq.${p.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ drive_folder_id: id }) });
    return id;
}

// ---------- Handler ----------
export default async function handler(req, res) {
    const origin = req.headers.origin || '';
    res.setHeader('Access-Control-Allow-Origin', origin || '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido' });

    try {
        if (!SERVICE_KEY) throw new HttpError(503, 'Falta SUPABASE_SERVICE_ROLE_KEY en Vercel');
        const { action, ...b } = req.body || {};
        const user = await usuarioDesdeToken(req);

        if (action === 'status') {
            let connected = false, email = null;
            if (GOOGLE_CLIENT_SECRET) {
                try { connected = !!(await getConfig('google_refresh_token')); email = await getConfig('google_email'); } catch (_) { connected = false; }
            }
            return res.json({ connected, email: user.rol === 'admin' ? email : null, secretConfigured: !!GOOGLE_CLIENT_SECRET });
        }

        if (action === 'connect') {
            if (user.rol !== 'admin') throw new HttpError(403, 'Solo un administrador puede conectar Drive');
            if (!GOOGLE_CLIENT_SECRET) throw new HttpError(503, 'Falta GOOGLE_CLIENT_SECRET en Vercel');
            const r = await fetch('https://oauth2.googleapis.com/token', {
                method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({ code: b.code, client_id: GOOGLE_CLIENT_ID, client_secret: GOOGLE_CLIENT_SECRET, redirect_uri: 'postmessage', grant_type: 'authorization_code' })
            });
            const j = await r.json();
            if (!r.ok) throw new HttpError(400, `Google: ${j.error_description || j.error}`);
            if (!j.refresh_token) throw new HttpError(400, 'Google no entregó acceso permanente. Quita el acceso de Novolt en myaccount.google.com/permissions y vuelve a intentar.');
            await setConfig('google_refresh_token', j.refresh_token);
            tokenCache = { token: j.access_token, exp: Date.now() + (j.expires_in - 120) * 1000 };
            try {
                const ui = await (await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: `Bearer ${j.access_token}` } })).json();
                if (ui.email) await setConfig('google_email', ui.email);
            } catch (_) {}
            return res.json({ ok: true });
        }

        if (action === 'disconnect') {
            if (user.rol !== 'admin') throw new HttpError(403, 'Solo administradores');
            await sb('novolt_config?key=in.(google_refresh_token,google_email)', { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
            tokenCache = { token: null, exp: 0 };
            return res.json({ ok: true });
        }

        if (action === 'folder') {
            const p = await proyectoAccesible(user, b.proyectoId);
            return res.json({ folderId: await carpetaProyecto(p) });
        }

        if (action === 'upload-session') {
            const p = await proyectoAccesible(user, b.proyectoId);
            const folderId = await carpetaProyecto(p);
            const token = await googleAccessToken();
            const r = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,webViewLink', {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': 'application/json; charset=UTF-8',
                    'X-Upload-Content-Type': b.mimeType || 'application/octet-stream',
                    ...(b.size ? { 'X-Upload-Content-Length': String(b.size) } : {}),
                    ...(origin ? { Origin: origin } : {})
                },
                body: JSON.stringify({ name: sanitizar(b.name) || 'archivo', parents: [folderId], mimeType: b.mimeType || 'application/octet-stream' })
            });
            if (!r.ok) throw new HttpError(502, `Drive: ${await r.text()}`);
            return res.json({ uploadUrl: r.headers.get('location'), folderId });
        }

        if (action === 'finalize') {
            const p = await proyectoAccesible(user, b.proyectoId);
            if (b.publico && b.fileId) {
                const info = await (await g(`/files/${encodeURIComponent(b.fileId)}?fields=parents&supportsAllDrives=true`)).json();
                if (!p.drive_folder_id || !(info.parents || []).includes(p.drive_folder_id)) throw new HttpError(403, 'El archivo no pertenece a este proyecto');
                await g(`/files/${encodeURIComponent(b.fileId)}/permissions?supportsAllDrives=true`, { method: 'POST', body: JSON.stringify({ role: 'reader', type: 'anyone' }) });
            }
            return res.json({ ok: true });
        }

        if (action === 'list') {
            const p = await proyectoAccesible(user, b.proyectoId);
            if (!p.drive_folder_id) return res.json({ files: [] });
            const q = `'${p.drive_folder_id}' in parents and trashed=false`;
            const r = await g(`/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true`);
            return res.json({ files: (await r.json()).files || [] });
        }

        throw new HttpError(400, 'Acción desconocida');
    } catch (e) {
        console.error(e);
        return res.status(e.status || 500).json({ error: e.message || 'Error' });
    }
}
