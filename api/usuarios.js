// api/usuarios.js — Gestión de usuarios de Novolt (solo administradores)
//
// Variables de entorno en Vercel:
//   SUPABASE_SERVICE_ROLE_KEY   (obligatoria — Supabase > Project Settings > API > service_role)
//   SUPABASE_URL / SUPABASE_ANON_KEY (opcionales, por defecto el proyecto de Novolt)

import crypto from 'crypto';

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://tkwbjgklfanfowvyhmuq.supabase.co';
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRrd2JqZ2tsZmFuZm93dnlobXVxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTAxMTc2NDUsImV4cCI6MjEwNTY5MzY0NX0.F5AEdZQMg_R8AF5QXDQ8-Lg6MOKiBVb8M8gG7Hmb_rE';
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

async function api(path, opts = {}) {
    const r = await fetch(`${SUPABASE_URL}${path}`, {
        ...opts,
        headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', ...(opts.headers || {}) }
    });
    const txt = await r.text();
    let data = null; try { data = txt ? JSON.parse(txt) : null; } catch (_) { data = txt; }
    if (!r.ok) {
        const msg = (data && (data.msg || data.message || data.error_description || data.error)) || txt;
        throw new HttpError(r.status === 422 ? 400 : 500, String(msg));
    }
    return data;
}

async function adminDesdeToken(req) {
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
    if (!token) throw new HttpError(401, 'Sin sesión');
    const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` } });
    if (!r.ok) throw new HttpError(401, 'Sesión inválida');
    const user = await r.json();
    const perfil = (await api(`/rest/v1/perfiles?id=eq.${user.id}&select=rol`))[0];
    if (!perfil || perfil.rol !== 'admin') throw new HttpError(403, 'Solo administradores');
    return user;
}

function generarClave() {
    const abc = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = crypto.randomBytes(10);
    let s = '';
    for (const b of bytes) s += abc[b % abc.length];
    return s.slice(0, 5) + '-' + s.slice(5);
}

const rolValido = (rol) => typeof rol === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(rol);

export default async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido' });

    try {
        if (!SERVICE_KEY) throw new HttpError(503, 'Falta SUPABASE_SERVICE_ROLE_KEY en Vercel');
        const yo = await adminDesdeToken(req);
        const { action, ...b } = req.body || {};

        if (action === 'list') {
            const [authData, perfiles] = await Promise.all([
                api('/auth/v1/admin/users?per_page=1000'),
                api('/rest/v1/perfiles?select=id,rol,nombre')
            ]);
            const porId = new Map(perfiles.map(p => [p.id, p]));
            const usuarios = (authData.users || []).map(u => ({
                id: u.id,
                email: u.email,
                nombre: porId.get(u.id)?.nombre || '',
                rol: porId.get(u.id)?.rol || null,
                ultimoAcceso: u.last_sign_in_at || null,
                creado: u.created_at,
                esYo: u.id === yo.id
            })).sort((a, z) => (a.rol === 'admin' ? 0 : 1) - (z.rol === 'admin' ? 0 : 1) || String(a.email).localeCompare(z.email));
            return res.json({ usuarios });
        }

        if (action === 'create') {
            const email = String(b.email || '').trim().toLowerCase();
            const nombre = String(b.nombre || '').trim();
            if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'Correo no válido');
            if (!rolValido(b.rol)) throw new HttpError(400, 'Rol no válido');
            const clave = generarClave();
            const nuevo = await api('/auth/v1/admin/users', {
                method: 'POST',
                body: JSON.stringify({ email, password: clave, email_confirm: true, user_metadata: { nombre } })
            });
            try {
                await api('/rest/v1/perfiles', {
                    method: 'POST',
                    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
                    body: JSON.stringify({ id: nuevo.id, rol: b.rol, nombre: nombre || email.split('@')[0] })
                });
            } catch (e) {
                await api(`/auth/v1/admin/users/${nuevo.id}`, { method: 'DELETE' }).catch(() => {});
                throw new HttpError(500, `No se pudo crear el perfil: ${e.message}`);
            }
            return res.json({ ok: true, id: nuevo.id, email, clave });
        }

        if (action === 'update') {
            if (!b.id) throw new HttpError(400, 'Falta el usuario');
            const cambios = {};
            if (b.rol !== undefined) {
                if (!rolValido(b.rol)) throw new HttpError(400, 'Rol no válido');
                if (b.id === yo.id && b.rol !== 'admin') throw new HttpError(400, 'No puedes quitarte el rol de administrador a ti mismo');
                cambios.rol = b.rol;
            }
            if (b.nombre !== undefined) cambios.nombre = String(b.nombre).trim();
            await api(`/rest/v1/perfiles?id=eq.${b.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(cambios) });
            return res.json({ ok: true });
        }

        if (action === 'reset-password') {
            if (!b.id) throw new HttpError(400, 'Falta el usuario');
            const clave = generarClave();
            await api(`/auth/v1/admin/users/${b.id}`, { method: 'PUT', body: JSON.stringify({ password: clave }) });
            return res.json({ ok: true, clave });
        }

        if (action === 'delete') {
            if (!b.id) throw new HttpError(400, 'Falta el usuario');
            if (b.id === yo.id) throw new HttpError(400, 'No puedes eliminar tu propia cuenta');
            await api(`/rest/v1/perfiles?id=eq.${b.id}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
            await api(`/auth/v1/admin/users/${b.id}`, { method: 'DELETE' });
            return res.json({ ok: true });
        }

        throw new HttpError(400, 'Acción desconocida');
    } catch (e) {
        console.error(e);
        return res.status(e.status || 500).json({ error: e.message || 'Error' });
    }
}
