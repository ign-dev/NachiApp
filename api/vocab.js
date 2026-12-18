module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método no permitido. Usa POST.' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'Falta configurar GEMINI_API_KEY en Vercel.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const topicName = String(body.topicName || '').trim();
    const level = String(body.level || 'Intermedio (B1-B2)').trim();
    const excludeWords = Array.isArray(body.excludeWords)
      ? body.excludeWords.map(w => String(w || '').trim()).filter(Boolean).slice(0, 150)
      : [];

    if (!topicName) {
      return res.status(400).json({ error: 'Debes indicar un tema.' });
    }

    if (topicName.length > 120) {
      return res.status(400).json({ error: 'El tema es demasiado largo (máximo 120 caracteres).' });
    }

    const isExpanding = excludeWords.length > 0;
    const deckInstruction = isExpanding
      ? 'Genera 1 mazo con exactamente 15 tarjetas nuevas.'
      : 'Genera 2 mazos temáticos con 10 tarjetas cada uno (20 tarjetas en total).';

    const avoidClause = isExpanding
      ? `No repitas ninguna de estas palabras o expresiones ya existentes: ${excludeWords.join(', ')}.`
      : '';

    const prompt = `Eres un profesor experto de inglés para hispanohablantes.
Crea vocabulario en inglés útil, natural y práctico sobre el tema: "${topicName}".
Nivel objetivo: ${level}.
${deckInstruction}
${avoidClause}

Devuelve ÚNICAMENTE un objeto JSON válido (sin markdown ni texto extra) con esta estructura exacta:
{
  "topicTitle": "Título corto y claro del tema en español",
  "emoji": "un único emoji representativo del tema",
  "topicDescription": "Descripción breve del tema en español",
  "decks": [
    {
      "name": "Nombre del mazo en español",
      "description": "Breve descripción del mazo en español",
      "cards": [
        {
          "front": "palabra o expresión en inglés",
          "partOfSpeech": "sustantivo, verbo, adjetivo, adverbio o expresión",
          "ipa": "/transcripción IPA/",
          "back": "traducción natural al español",
          "synonyms": "1 o 2 sinónimos en inglés separados por coma",
          "exampleEn": "Oración de ejemplo natural en inglés usando el término",
          "exampleEs": "Traducción natural al español de la oración de ejemplo",
          "notes": "Nota breve en español sobre uso, registro o matiz"
        }
      ]
    }
  ]
}`;

    const response = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.7,
            responseMimeType: 'application/json',
            thinkingConfig: { thinkingBudget: 0 }
          }
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      const apiMsg = data?.error?.message || 'Error al consultar la API de Gemini.';
      return res.status(response.status).json({ error: apiMsg });
    }

    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const cleaned = rawText
      .trim()
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim();

    const parsed = JSON.parse(cleaned);

    if (!parsed || !Array.isArray(parsed.decks) || parsed.decks.length === 0) {
      return res.status(502).json({ error: 'La IA no devolvió mazos válidos.' });
    }

    return res.status(200).json(parsed);
  } catch (err) {
    console.error('Error en /api/vocab:', err);
    return res.status(500).json({ error: 'Error interno al generar el vocabulario.' });
  }
};