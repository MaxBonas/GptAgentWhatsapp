// bridge.js
// Microservicio de ejemplo para conectar WhatsApp Cloud API con un agente
// creado con OpenAI Agent Builder. Este script está pensado para un
// despliegue rápido en cualquier plataforma Node y para su uso en un
// repositorio independiente.  Maneja la verificación de webhook, la
// descarga de medios, transcripción de audio, normalización de la
// entrada y la llamada al flujo del agente.

const express = require('express');
require('dotenv').config();
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const dayjs = require('dayjs');
const { OpenAI } = require('openai');

const GRAPH_API_HOSTS = new Set(['graph.facebook.com', 'lookaside.fbsbx.com']);

function requireNumericId(value, label) {
  const normalized = String(value || '');
  if (!/^\d+$/.test(normalized)) {
    throw new Error(`Invalid ${label}`);
  }
  return normalized;
}

function requireTrustedMediaUrl(value) {
  const parsed = new URL(value);
  if (parsed.protocol !== 'https:' || !GRAPH_API_HOSTS.has(parsed.hostname)) {
    throw new Error('Untrusted WhatsApp media URL');
  }
  return parsed.toString();
}

const app = express();

app.use(express.json({ verify: (req, res, buf) => {
  req.rawBody = buf.toString('utf8');
}}));

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// Verificación de webhook (GET)
app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && token === process.env.VERIFY_TOKEN) {
    if (typeof challenge !== 'string' || !/^\d{1,20}$/.test(challenge)) {
      return res.sendStatus(400);
    }
    return res.status(200).type('text/plain').end(challenge);
  }
  return res.sendStatus(403);
});

// Procesa eventos entrantes (POST)
app.post('/webhook', async (req, res) => {
  const body = req.body;
  if (body.object !== 'whatsapp_business_account') {
    return res.sendStatus(404);
  }
  try {
    for (const entry of body.entry || []) {
      for (const change of entry.changes || []) {
        const value = change.value || {};
        const phoneNumberId = value.metadata?.phone_number_id;
        for (const message of value.messages || []) {
          const from = message.from;
          const type = message.type;
          let userText = '';
          const attachments = [];
          if (type === 'text') {
            userText = message.text?.body || '';
          } else if (type === 'audio') {
            const mediaId = message.audio?.id;
            const url = await getMediaUrl(mediaId);
            const data = await downloadMedia(url);
            userText = await transcribeAudio(data);
            attachments.push({ type: 'audio', url });
          } else if (type === 'image') {
            const mediaId = message.image?.id;
            const url = await getMediaUrl(mediaId);
            attachments.push({ type: 'image', url });
            userText = message.image?.caption || '(Imagen sin texto)';
          } else {
            userText = `(Mensaje de tipo ${type} recibido)`;
          }
          const conversationId = `${from}_${phoneNumberId}`;
          await appendToLog(conversationId, from, type, userText, attachments);
          let reply;
          if (type === 'text' && userText.trim().startsWith('/')) {
            const cmd = userText.trim().split(' ')[0].toLowerCase();
            if (cmd === '/resumen') {
              reply = { reply_text: await getDailySummary(conversationId), reply_actions: [] };
            } else if (cmd === '/ultimos') {
              const parts = userText.trim().split(' ');
              const n = parseInt(parts[1], 10) || 20;
              reply = { reply_text: await getLastNMessages(conversationId, n), reply_actions: [] };
            } else if (cmd === '/buscar') {
              const term = userText.trim().slice(cmd.length).trim();
              reply = { reply_text: await searchInLogs(conversationId, term), reply_actions: [] };
            } else {
              reply = { reply_text: 'Comando no reconocido.', reply_actions: [] };
            }
          } else {
            const agentInput = {
              input_as_text: userText,
              user_phone: from,
              conversation_id: conversationId,
              channel: 'whatsapp',
              message_type: type,
              attachments,
            };
            reply = await callAgent(agentInput);
          }
          await sendWhatsAppMessage(phoneNumberId, from, reply.reply_text);
          await appendToLog(conversationId, phoneNumberId, 'text', reply.reply_text, []);
        }
      }
    }
    res.sendStatus(200);
  } catch (error) {
    console.error(error);
    res.sendStatus(500);
  }
});

async function getMediaUrl(mediaId) {
  const safeMediaId = requireNumericId(mediaId, 'media id');
  const url = `https://graph.facebook.com/v19.0/${safeMediaId}`;
  const { data } = await axios.get(url, {
    params: { fields: 'url' },
    headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` },
  });
  return requireTrustedMediaUrl(data.url);
}

async function downloadMedia(url) {
  const res = await axios.get(requireTrustedMediaUrl(url), {
    responseType: 'arraybuffer',
    headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` },
  });
  return res.data;
}

async function transcribeAudio(buffer) {
  const resp = await openai.audio.transcriptions.create({
    file: buffer,
    model: 'whisper-1',
    response_format: 'text',
  });
  return resp.text.trim();
}

async function callAgent(agentInput) {
  try {
    const response = await openai.responses.create({
      model: 'gpt-5',
      instructions: [
        'You are Agente Hijo, a WhatsApp bot. Respond in the same language as the user.',
        'Always return a JSON object with keys:\nreply_text: the reply body\nreply_actions: an array of strings recommending actions or next steps.',
      ].join('\n'),
      messages: [ { role: 'user', content: agentInput.input_as_text } ],
    });
    const result = await openai.responses.get({ response_id: response.id });
    let content = result.response;
    let parsed;
    try {
      parsed = typeof content === 'string' ? JSON.parse(content) : content;
    } catch (e) {
      parsed = { reply_text: content.toString(), reply_actions: [] };
    }
    return parsed;
  } catch (err) {
    console.error('Error calling agent:', err);
    return { reply_text: 'Lo siento, ha ocurrido un error.', reply_actions: [] };
  }
}

async function sendWhatsAppMessage(phoneNumberId, to, body) {
  const safePhoneNumberId = requireNumericId(phoneNumberId, 'phone number id');
  const url = `https://graph.facebook.com/v19.0/${safePhoneNumberId}/messages`;
  await axios.post(url, {
    messaging_product: 'whatsapp',
    to,
    type: 'text',
    text: { body },
  }, {
    headers: {
      Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`,
      'Content-Type': 'application/json',
    },
  });
}

async function appendToLog(conversationId, author, type, content, attachments) {
  const dateStr = dayjs().format('YYYY-MM-DD');
  const dir = path.join(__dirname, 'logs', conversationId);
  await fs.promises.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${dateStr}.md`);
  const time = dayjs().format('HH:mm:ss');
  let line = `[${time}] **${author}** (${type}) → ${content}`;
  if (attachments && attachments.length > 0) {
    const links = attachments.map(a => `[${a.type}](${a.url})`).join(' ');
    line += ` ${links}`;
  }
  line += '\n';
  await fs.promises.appendFile(file, line, 'utf8');
}

async function getDailySummary(conversationId) {
  const dateStr = dayjs().format('YYYY-MM-DD');
  const file = path.join(__dirname, 'logs', conversationId, `${dateStr}.md`);
  try {
    const content = await fs.promises.readFile(file, 'utf8');
    const lines = content.trim().split('\n');
    const last10 = lines.slice(-10).join('\n');
    return `Resumen de hoy:\n${last10}`;
  } catch (err) {
    return 'No hay registros para hoy.';
  }
}

async function getLastNMessages(conversationId, n) {
  const dir = path.join(__dirname, 'logs', conversationId);
  try {
    const files = (await fs.promises.readdir(dir)).sort();
    let entries = [];
    for (const file of files) {
      const filePath = path.join(dir, file);
      const content = await fs.promises.readFile(filePath, 'utf8');
      entries = entries.concat(content.trim().split('\n'));
    }
    const last = entries.slice(-n).join('\n');
    return last || 'No hay mensajes.';
  } catch (err) {
    return 'No hay mensajes.';
  }
}

async function searchInLogs(conversationId, term) {
  if (!term) return 'Debes proporcionar un término para buscar.';
  const dir = path.join(__dirname, 'logs', conversationId);
  try {
    const files = await fs.promises.readdir(dir);
    let matches = [];
    for (const file of files) {
      const filePath = path.join(dir, file);
      const content = await fs.promises.readFile(filePath, 'utf8');
      const lines = content.trim().split('\n');
      matches = matches.concat(lines.filter(l => l.toLowerCase().includes(term.toLowerCase())));
    }
    if (matches.length === 0) return 'No se encontraron coincidencias.';
    return matches.slice(-20).join('\n');
  } catch (err) {
    return 'No hay registros para buscar.';
  }
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Bridge listening on ${PORT}`);
});
