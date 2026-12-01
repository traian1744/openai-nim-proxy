const express = require('express');
const cors = require('cors');
const axios = require('axios');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json({ limit: '4mb' }));
app.use(express.static('public'));

// API configuration
const API_BASE_URL = (
  process.env.AI_BASE_URL ||
  'https://openrouter.ai/api/v1'
).replace(/\/+$/, '');

const API_KEY = process.env.AI_API_KEY;
const MODEL = process.env.AI_MODEL;
const PROXY_KEY = process.env.PROXY_KEY;

const ENABLE_THINKING =
  process.env.ENABLE_THINKING === 'true';

const IS_OPENROUTER =
  new URL(API_BASE_URL).hostname === 'openrouter.ai';

// Protect proxy endpoints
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

// Health check
app.get(['/', '/health'], (req, res) => {
  res.json({
    status: 'ok',
    service: 'Universal AI Proxy',
    model: MODEL,
    thinking_mode: ENABLE_THINKING
  });
});

// List models
app.get('/v1/models', (req, res) => {
  res.json({
    object: 'list',
    data: [
      {
        id: MODEL,
        object: 'model',
        owned_by: 'universal-proxy'
      }
    ]
  });
});

// Chat completions
app.post('/v1/chat/completions', async (req, res) => {
  try {
    const body = req.body;
    const stream = body.stream === true;

    if (!Array.isArray(body.messages)) {
      return res.status(400).json({
        error: { message: 'Invalid messages array' }
      });
    }

    const request = {
      model: MODEL,
      messages: body.messages,
      temperature: body.temperature ?? 0.6,
      stream
    };

    // Forward optional generation parameters
  const IS_GOOGLE =
    new URL(API_BASE_URL).hostname ===
    'generativelanguage.googleapis.com';
  
  const parameters = IS_GOOGLE
    ? [
        'top_p',
        'stop'
      ]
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

    // Do not impose a limit when Janitor sends 0
    const maxTokens =
      body.max_completion_tokens ?? body.max_tokens;

    if (Number.isInteger(maxTokens) && maxTokens > 0) {
      request.max_tokens = maxTokens;
    }

    // OpenRouter-specific reasoning configuration
    if (IS_OPENROUTER) {
      request.reasoning = {
        enabled: ENABLE_THINKING,
        exclude: true
      };
    }

    if (new URL(API_BASE_URL).hostname === 'integrate.api.nvidia.com') {
    if (MODEL === 'mistralai/mistral-large-4-1t-a52b') {
  const allowed = [
    'model',
    'messages',
    'temperature',
    'max_tokens',
    'stream'
  ];

  for (const key of Object.keys(request)) {
    if (!allowed.includes(key)) {
      delete request[key];
    }
  }

const effort =
  body.reasoning_effort ??
  body.reasoning?.effort ??
  body.reasoningEffort;

request.reasoning_effort =
  ['low', 'medium', 'high'].includes(effort)
    ? effort
    : 'low';

console.log(
  'Received reasoning:', effort,
  '| Applied reasoning:', request.reasoning_effort
);


}
  
    if (
      MODEL.startsWith('nvidia/nemotron-3.5') ||
      MODEL.startsWith('nvidia/nemotron-3-ultra')
    ) {
      request.chat_template_kwargs = {
        enable_thinking: ENABLE_THINKING
      };
    }
  
    if (
      MODEL === 'z-ai/glm-5.3-flash' ||
      MODEL === 'moonshotai/kimi-k3.1-pro'
    ) {
      request.reasoning_effort =
        ENABLE_THINKING ? 'high' : 'low';
  
      delete request.top_k;
      delete request.min_p;
      delete request.repetition_penalty;
      delete request.frequency_penalty;
      delete request.presence_penalty;
    }
  }  
    
    console.log('Requested model:', MODEL);

    const response = await axios.post(
      `${API_BASE_URL}/chat/completions`,
      request,
      {
        headers: {
          Authorization: `Bearer ${API_KEY}`,
          'Content-Type': 'application/json'
        },
        responseType: stream ? 'stream' : 'json',
        validateStatus: () => true,
        timeout: 120000
      }
    );

    res.status(response.status);

    if (stream) {
      res.setHeader(
        'Content-Type',
        response.headers['content-type'] ||
        'text/event-stream'
      );

      res.setHeader('Cache-Control', 'no-cache');

      res.on('close', () => {
        response.data.destroy();
      });

      response.data.on('error', () => {
        res.end();
      });

      response.data.pipe(res);
    } else {
      res.json(response.data);
    }

  } catch (error) {
    console.error('Proxy error:', error.message);

    if (!res.headersSent) {
      res.status(error.response?.status || 500).json({
        error: {
          message: error.message,
          type: 'proxy_error'
        }
      });
    } else {
      res.end();
    }
  }
});

// Unsupported endpoints
app.all('*', (req, res) => {
  res.status(404).json({
    error: {
      message: `Endpoint ${req.path} not found`
    }
  });
});

if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Universal AI Proxy running on ${PORT}`);
  });
}

module.exports = app;
