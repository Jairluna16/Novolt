// api/gemini.js — Proxy seguro para Google Gemini (soporta claves AQ.)
export default async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido' });

    const { question, contexto } = req.body || {};
    if (!question) return res.status(400).json({ error: 'Falta la pregunta' });

    const API_KEY = process.env.GEMINI_API_KEY;
    if (!API_KEY) return res.status(500).json({ error: 'API key no configurada en el servidor' });

    const sysPrompt = `Eres el asistente de Novolt, un sistema de gestión de proyectos solares y certificaciones eléctricas. 
Responde de forma cortés, profesional y CONCISA (máximo 2-3 líneas). 
Datos actuales del sistema: ${contexto || 'sin datos'}`;

    try {
        // ⚡ CAMBIO: El endpoint ya no lleva la clave en la URL.
        // Se envía en el header 'x-goog-api-key'.
        const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent`,
            {
                method: 'POST',
                headers: { 
                    'Content-Type': 'application/json',
                    'x-goog-api-key': API_KEY  // ✅ Autenticación correcta para claves AQ.
                },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: question }] }],
                    systemInstruction: { parts: [{ text: sysPrompt }] }
                })
            }
        );

        const data = await response.json();

        if (!response.ok) {
            console.error('Gemini API error:', data);
            return res.status(response.status).json({ 
                error: data.error?.message || 'Error de Gemini' 
            });
        }

        const aiText = data.candidates?.[0]?.content?.parts?.[0]?.text || 'No pude procesar la respuesta.';
        return res.status(200).json({ text: aiText });
    } catch (err) {
        console.error('Proxy error:', err);
        return res.status(500).json({ error: 'Error interno del servidor' });
    }
}
