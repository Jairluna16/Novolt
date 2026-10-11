// api/gemini.js — Proxy Gemini con la API nueva (Interactions)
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
        // ✅ NUEVA API: /v1beta/interactions con el modelo gemini-3.8-flash
        const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/interactions`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-goog-api-key': API_KEY
                },
                body: JSON.stringify({
                    model: 'gemini-3.8-flash',
                    input: question,
                    system_instruction: sysPrompt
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

        // ✅ Nueva estructura de respuesta: buscar el texto en steps[].content[].text
        let aiText = 'No pude procesar la respuesta.';
        if (Array.isArray(data.steps)) {
            for (const step of data.steps) {
                if (step.type === 'model_output' && Array.isArray(step.content)) {
                    for (const block of step.content) {
                        if (block.type === 'text' && block.text) {
                            aiText = block.text;
                            break;
                        }
                    }
                }
                if (aiText !== 'No pude procesar la respuesta.') break;
            }
        }
        // Por si acaso también viene en otros formatos
        if (aiText === 'No pude procesar la respuesta.' && data.output_text) {
            aiText = data.output_text;
        }

        return res.status(200).json({ text: aiText });
    } catch (err) {
        console.error('Proxy error:', err);
        return res.status(500).json({ error: 'Error interno del servidor' });
    }
}
