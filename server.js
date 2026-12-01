
const express = require('express');
const cors = require('cors');
const axios = require('axios');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;
const REVISION = 'mistral-fix-v1';

const API_BASE_URL = (process.env.AI_BASE_URL ||
  'https://integrate.api.nvidia.com/v1').trim().replace(/\/+$/, '');
const API_KEY = (process.env.AI_API_KEY || process.env.NIM_API_KEY || '').trim();
const MODEL = (process.env.AI_MODEL || '').trim();
const PROXY_KEY = (process.env.PROXY_KEY || '').trim();
const ENABLE_THINKING = process.env.ENABLE_THINKING === 'true';
const MISTRAL_MINIMAL = process.env.MISTRAL_MINIMAL === 'true';

const HOST = new URL(API_BASE_URL).hostname;
const IS_NVIDIA = HOST === 'integrate.api.nvidia.com';
const IS_GOOGLE = HOST === 'generativelanguage.googleapis.com';
const IS_OPENROUTER = HOST === 'openrouter.ai';
const IS_MISTRAL = IS_NVIDIA && MODEL === 'mistralai/mistral-large-4-1t-a52b';

app.use(cors());
app.use(express.json({ limit: '4mb' }));
app.use(express.static('public'));

app.use('/v1', (req, res, next) => {
  if (!API_KEY || !MODEL || !PROXY_KEY) {
    return res.status(503).json({
      error: { message: 'Server configuration missing' }
    });
  }

  if (req.headers.authorization !== `Bearer ${PROXY_KEY}`) {
    return res.status(401).json({
      error: { message: 'Invalid proxy key' }
    });
  }

  next();
});

app.get(['/', '/health'], (req, res) => {
  res.json({
    status: 'ok',
    revision: REVISION,
    provider: HOST,
    model: MODEL,
    thinking_mode: ENABLE_THINKING,
    mistral_minimal: IS_MISTRAL && MISTRAL_MINIMAL
  });
});

app.get('/v1/models', (req, res) => {
  res.json({
    object: 'list',
    data: [{
      id: MODEL,
      object: 'model',
      owned_by: 'universal-proxy'
    }]
  });
});

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

// Text-only adaptation for Janitor + Mistral.
// Consolidate system instructions at the beginning.
function normalizeMistral(messages) {
  const system = [];
  const history = [];

  for (const [i, m] of messages.entries()) {
    if (!m || typeof m !== 'object') {
      throw badRequest(`Invalid message at index ${i}`);
    }

    const role = m.role === 'developer' ? 'system' : m.role;

    if (
      !['system', 'user', 'assistant'].includes(role) ||
      (m.tool_calls && (!Array.isArray(m.tool_calls) || m.tool_calls.length))
    ) {
      throw badRequest(
        `Mistral text proxy: unsupported role or tool call at index ${i}`
      );
    }

    let content = m.content;

    if (Array.isArray(content)) {
      if (!content.every(p =>
        p && p.type === 'text' && typeof p.text === 'string'
      )) {
        throw badRequest(
          `Mistral text proxy: non-text content at index ${i}`
        );
      }

      content = content.map(p => p.text).join('');
    }

    if (content == null) content = '';

    if (typeof content !== 'string') {
      throw badRequest(`Invalid content at index ${i}`);
    }

    // Remove empty placeholders without trimming actual text.
    if (!content.trim()) {
      if (
        role === 'assistant' &&
        typeof m.reasoning_content === 'string' &&
        m.reasoning_content.trim()
      ) {
        throw badRequest(
          `Assistant message at index ${i} has reasoning but no text`
        );
      }

      continue;
    }

    if (role === 'system') {
      system.push(content);
    } else {
      const clean = { role, content };

      if (
        role === 'assistant' &&
        typeof m.reasoning_content === 'string' &&
        m.reasoning_content
      ) {
        clean.reasoning_content = m.reasoning_content;
      }

      history.push(clean);
    }
  }

  const result = system.length
    ? [{ role: 'system', content: system.join('\n\n') }, ...history]
    : history;

  if (!result.length) {
    throw badRequest('No nonempty messages to send');
  }

  return result;
}

function numeric(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }

  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  }
}

function inRange(target, key, value, min, max, exclusiveMin = false) {
  const n = numeric(value);

  if (
    n !== undefined &&
    (exclusiveMin ? n > min : n >= min) &&
    n <= max
  ) {
    target[key] = n;
  }
}

function outputLimit(body) {
  const n = numeric(body.max_completion_tokens ?? body.max_tokens);

  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

function buildRequest(body) {
  if (!Array.isArray(body.messages) || !body.messages.length) {
    throw badRequest('Invalid messages array');
  }

  const stream = body.stream === true;
  const maxTokens = outputLimit(body);

  // Mistral-specific request
  if (IS_MISTRAL) {
    const request = {
      model: MODEL,
      messages: normalizeMistral(body.messages),
      stream
    };

    const rawEffort =
      body.reasoning_effort ??
      body.reasoning?.effort ??
      body.reasoningEffort;

    const effort = typeof rawEffort === 'string'
      ? rawEffort.trim().toLowerCase()
      : undefined;

    request.reasoning_effort =
      ['low', 'medium', 'high'].includes(effort)
        ? effort
        : (ENABLE_THINKING ? 'high' : 'low');

    // Minimal mode isolates potentially incompatible parameters.
    if (!MISTRAL_MINIMAL) {
      inRange(request, 'temperature', body.temperature, 0, 2);
      inRange(request, 'top_p', body.top_p, 0, 1, true);

      if (maxTokens !== undefined && maxTokens <= 262144) {
        request.max_tokens = maxTokens;
      }
    }

    return request;
  }

  // Default behavior for other providers and models.
  const request = {
    model: MODEL,
    messages: body.messages,
    temperature: body.temperature ?? 0.6,
    stream
  };

  const parameters = IS_GOOGLE
    ? ['top_p', 'stop']
    : [
        'top_p',
        'top_k',
        'min_p',
        'frequency_penalty',
        'presence_penalty',
        'repetition_penalty',
        'stop',
        'seed'
      ];

  for (const param of parameters) {
    if (body[param] !== undefined) {
      request[param] = body[param];
    }
  }

  if (maxTokens !== undefined) {
    request.max_tokens = maxTokens;
  }

  // OpenRouter reasoning configuration.
  if (IS_OPENROUTER) {
    request.reasoning = {
      enabled: ENABLE_THINKING,
      exclude: true
    };
  }

  // NVIDIA Nemotron reasoning configuration.
  if (
    IS_NVIDIA &&
    (
      MODEL.startsWith('nvidia/nemotron-3.5') ||
      MODEL.startsWith('nvidia/nemotron-3-ultra')
    )
  ) {
    request.chat_template_kwargs = {
      enable_thinking: ENABLE_THINKING
    };
  }

  // GLM and Kimi reasoning configuration.
  if (
    IS_NVIDIA &&
    [
      'z-ai/glm-5.3-flash',
      'moonshotai/kimi-k3.1-pro'
    ].includes(MODEL)
  ) {
    request.reasoning_effort =
      ENABLE_THINKING ? 'high' : 'low';

    for (const k of [
      'top_k',
      'min_p',
      'repetition_penalty',
      'frequency_penalty',
      'presence_penalty'
    ]) {
      delete request[k];
    }
  }

  return request;
}

// Diagnostic metadata without conversation content.
function messageSummary(messages) {
  const roles = {};

  for (const m of messages) {
    const role = [
      'system',
      'user',
      'assistant',
      'developer',
      'tool'
    ].includes(m?.role) ? m.role : 'other';

    roles[role] = (roles[role] || 0) + 1;
  }

  const roleSequence = messages.map(m =>
    [
      'system',
      'user',
      'assistant',
      'developer',
      'tool'
    ].includes(m?.role) ? m.role : 'other'
  );

  return {
    count: messages.length,
    roles,
    firstRoles: roleSequence.slice(0, 8),
    lastRoles: roleSequence.slice(-8),
    messageBytes: Buffer.byteLength(
      JSON.stringify(messages),
      'utf8'
    )
  };
}

// Chat completions endpoint.
app.post('/v1/chat/completions', async (req, res) => {
  try {
    const request = buildRequest(req.body || {});
    const stream = request.stream;

    // Never log API keys, headers or conversation text.
    console.log('Upstream request:', JSON.stringify({
      revision: REVISION,
      provider: HOST,
      model: MODEL,
      fields: Object.keys(request),
      stream,
      minimal: IS_MISTRAL && MISTRAL_MINIMAL,
      reasoning_effort: request.reasoning_effort,
      temperature: numeric(request.temperature),
      top_p: numeric(request.top_p),
      max_tokens: request.max_tokens,
      incoming: messageSummary(req.body.messages),
      outgoing: messageSummary(request.messages)
    }));

    const upstream = await axios.post(
      `${API_BASE_URL}/chat/completions`,
      request,
      {
        headers: {
          Authorization: `Bearer ${API_KEY}`,
          'Content-Type': 'application/json',
          Accept: stream
            ? 'text/event-stream'
            : 'application/json'
        },
        responseType: stream ? 'stream' : 'json',
        validateStatus: () => true,
        timeout: 120000
      }
    );

    console.log('Upstream status:', upstream.status);

    res.status(upstream.status);

    if (upstream.headers['retry-after']) {
      res.setHeader(
        'Retry-After',
        upstream.headers['retry-after']
      );
    }

    if (!stream) {
      return res.json(upstream.data);
    }

    // Preserve upstream errors and successful SSE streams.
    const contentType =
      upstream.headers['content-type'] ||
      (
        upstream.status >= 400
          ? 'application/json'
          : 'text/event-stream'
      );

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'no-cache');

    res.on('close', () => {
      upstream.data.destroy();
    });

    upstream.data.on('error', () => {
      if (!res.writableEnded) res.end();
    });

    upstream.data.pipe(res);

  } catch (error) {
    console.error(
      'Proxy error:',
      error.status || error.code || 'unknown'
    );

    if (res.headersSent) {
      return res.end();
    }

    const status =
      error.status ||
      error.response?.status ||
      (error.code === 'ECONNABORTED' ? 504 : 502);

    return res.status(status).json({
      error: {
        message: error.status === 400
          ? error.message
          : 'Upstream request failed',
        type: 'proxy_error'
      }
    });
  }
});

app.all('*', (req, res) => {
  res.status(404).json({
    error: {
      message: `Endpoint ${req.path} not found`
    }
  });
});

if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Universal AI Proxy listening on ${PORT}`);
  });
}

module.exports = app;
