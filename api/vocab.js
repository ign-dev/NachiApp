const DEFAULT_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash'
];

const RETRIABLE_STATUSES = new Set([404, 429, 500, 502, 503, 504]);

function getModelList() {
  const configured = (process.env.GEMINI_MODELS || '')
    .split(',')
    .map(m => m.trim())
    .filter(Boolean);

  return configured.length > 0 ? configured : DEFAULT_MODELS;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function extractParsedVocab(data) {
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const rawText = parts
    .filter(p => !p.thought && typeof p.text === 'string')
    .map(p => p.text)
    .join('');

  const cleaned = rawText
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim();

  if (!cleaned) return null;

  const parsed = JSON.parse(cleaned);
  if (!parsed || !Array.isArray(parsed.decks) || parsed.decks.length === 0) {
    return null;
  }

  return parsed;
}

async function callGeminiModel(model, prompt, apiKey) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch(
      `[https://generativelanguage.googleapis.com/v1beta/models/$](https://generativelanguage.googleapis.com/v1beta/models/$){model}:generateContent`,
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
            responseMimeType: 'application/json'
          }
        }),
        signal: controller.signal
      }
    );

    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, data };
  } catch (err) {
    if (err.name === 'AbortError') {
      return {
        ok: false,
        status: 504,
        data: { error: { message: 'Tiempo de espera agotado al consultar el modelo.' } }
      };
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

function getFriendlyErrorMessage(status, apiMsg) {
  if (status === 503) {
    return 'El servicio de IA está con alta demanda en este momento. Intenta de nuevo en unos segundos.';
  }
  if (status === 429) {
    return 'Se alcanzó el límite temporal de consultas a la IA. Espera unos segundos e intenta nuevamente.';
  }
  if (status === 504) {
    return 'La IA tardó demasiado en responder. Intenta nuevamente.';
  }
  return apiMsg || 'Error al consultar la API de Gemini.';
}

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

    const models = getModelList();
    let lastStatus = 502;
    let lastApiMsg = '';

    for (let i = 0; i < models.length; i++) {
      const model = models[i];
      const result = await callGeminiModel(model, prompt, apiKey);

      if (result.ok) {
        try {
          const parsed = extractParsedVocab(result.data);
          if (parsed) {
            return res.status(200).json(parsed);
          }
          console.warn(`[/api/vocab] El modelo ${model} devolvió un JSON sin mazos válidos.`);
          lastStatus = 502;
          lastApiMsg = 'La IA no devolvió mazos válidos.';
        } catch (parseErr) {
          console.warn(`[/api/vocab] Error al parsear respuesta de ${model}:`, parseErr.message);
          lastStatus = 502;
          lastApiMsg = 'La IA devolvió un formato inválido.';
        }
      } else {
        lastStatus = result.status;
        lastApiMsg = result.data?.error?.message || '';
        console.warn(`[/api/vocab] Falló ${model} (${result.status}): ${lastApiMsg}`);

        // Si el error no es temporal ni de disponibilidad (ej. 400 o 401/403), no conviene reintentar
        if (!RETRIABLE_STATUSES.has(result.status)) {
          return res.status(result.status).json({
            error: getFriendlyErrorMessage(result.status, lastApiMsg)
          });
        }
      }

      if (i < models.length - 1) {
        await sleep(300);
      }
    }

    return res.status(lastStatus).json({
      error: getFriendlyErrorMessage(lastStatus, lastApiMsg)
    });
  } catch (err) {
    console.error('Error en /api/vocab:', err);
    return res.status(500).json({ error: 'Error interno al generar el vocabulario.' });
  }
};