// api/gemini.js — Proxy Groq (compatible con OpenAI)
export default async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido' });

    const { question, contexto } = req.body || {};
    if (!question) return res.status(400).json({ error: 'Falta la pregunta' });

    const API_KEY = process.env.GROQ_API_KEY;
    if (!API_KEY) return res.status(500).json({ error: 'API key no configurada' });

    const sysPrompt = `Eres el asistente de Novolt, un sistema de gestión de proyectos solares. Responde cortés y CONCISO (máx 2-3 líneas). Datos: ${contexto || 'sin datos'}`;

    try {
        const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${API_KEY}`
            },
            body: JSON.stringify({
                model: 'llama-3.3-70b-versatile',
                messages: [
                    { role: 'system', content: sysPrompt },
                    { role: 'user', content: question }
                ],
                max_tokens: 500,
                temperature: 0.7
            })
        });

        const data = await response.json();

        if (!response.ok) {
            console.error('Groq error:', data);
            return res.status(response.status).json({
                error: data.error?.message || 'Error de Groq'
            });
        }

        const aiText = data.choices?.[0]?.message?.content || 'No pude procesar.';
        return res.status(200).json({ text: aiText });
    } catch (err) {
        console.error('Proxy error:', err);
        return res.status(500).json({ error: 'Error interno' });
    }
}
