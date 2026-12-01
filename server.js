// server.js - OpenAI to NVIDIA NIM API Proxy
const express = require('express');
const cors = require('cors');
const axios = require('axios');
require('dotenv').config();
const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// NVIDIA NIM API configuration
const NIM_API_BASE = process.env.NIM_API_BASE || 'https://integrate.api.nvidia.com/v1';
const NIM_API_KEY = process.env.NIM_API_KEY;

// 🔥 REASONING DISPLAY TOGGLE - Shows/hides reasoning in output
const SHOW_REASONING = false; // Set to true to show reasoning with <think> tags

// 🔥 THINKING MODE TOGGLE - Enables thinking for specific models that support it
const ENABLE_THINKING_MODE = false; // Set to true to enable chat_template_kwargs thinking parameter

// Model mapping (adjust based on available NIM models)
const MODEL_MAPPING = {
  'gpt-3.5-turbo': 'z-ai/glm-5-3-flash',
  'gpt-4': 'nvidia/nemotron-3-ultra-550b-a55b',
  'gpt-4-turbo': 'google/gemma-4-31B',
  'gpt-4o': 'google/diffusiongemma-26b-a4b-it',
  'claude-3-opus': 'deepseek-ai/deepseek-v3.2',
  'claude-3-sonnet': 'nvidia/llama-3.1-nemotron-70b-instruct',
  'gemini-pro': 'meta/llama-3.1-8b-instruct'
};

// Add this AFTER your chat completions endpoint in server.js

// 🔥 VIDEO GENERATION ENDPOINT (Text-to-Video)
app.post('/v1/video/generation', async (req, res) => {
  try {
    const {
      prompt,
      negative_prompt = "",
      num_frames = 24,
      guidance_scale = 7.5,
      seed = null
    } = req.body;

    // First, check if NVIDIA NIM supports video
    // You might need a different model/endpoint
    const videoRequest = {
      model: "nvidia/videoldm",  // Verify this model exists
      prompt: prompt,
      negative_prompt: negative_prompt,
      num_frames: num_frames,
      guidance_scale: guidance_scale,
      seed: seed || Math.floor(Math.random() * 1000000)
    };

    console.log("Sending video request to NVIDIA:", videoRequest);

    const response = await axios.post(
      `${NIM_API_BASE}/video/generation`,  // ⚠ Check actual endpoint
      videoRequest,
      {
        headers: {
          'Authorization': `Bearer ${NIM_API_KEY}`,
          'Content-Type': 'application/json'
        }
      }
    );

    res.json({
      success: true,
      video_data: response.data.video_data || response.data.output,
      details: response.data
    });

  } catch (error) {
    console.error('Video generation error:', error.response?.data || error.message);

    // Fallback: If NVIDIA doesn't have video, use a placeholder
    res.status(501).json({
      error: {
        message: "Video generation not available. Check if NVIDIA NIM supports video models.",
        nvidia_error: error.response?.data?.error,
        suggestion: "Try text-only chat for now"
      }
    });
  }
});

// 🔥 IMAGE-TO-VIDEO ENDPOINT (If available)
app.post('/v1/image-to-video', async (req, res) => {
  try {
    const { image, prompt, duration = 4 } = req.body;

    if (!image || !prompt) {
      return res.status(400).json({
        error: "Both image (base64) and prompt are required"
      });
    }

    console.log("Image-to-video request received");

    // Check if NVIDIA supports this
    res.status(501).json({
      error: {
        message: "Image-to-video not yet implemented with NVIDIA NIM",
        suggestion: "Use /v1/video/generation for text-to-video first"
      }
    });

  } catch (error) {
    console.error("Image-to-video error:", error);
    res.status(500).json({ error: error.message });
  }
});

app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    service: 'OpenAI to NVIDIA NIM Proxy',
    reasoning_display: SHOW_REASONING,
    thinking_mode: ENABLE_THINKING_MODE
  });
});

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'OpenAI to NVIDIA NIM Proxy',
    reasoning_display: SHOW_REASONING,
    thinking_mode: ENABLE_THINKING_MODE
  });
});

// List models endpoint (OpenAI compatible)
app.get('/v1/models', (req, res) => {
  const models = Object.keys(MODEL_MAPPING).map(model => ({
    id: model,
    object: 'model',
    created: Date.now(),
    owned_by: 'nvidia-nim-proxy'
  }));

  res.json({
    object: 'list',
    data: models
  });
});
// IMAGE GENERATION
app.post('/v1/images/generations', async (req,res)=>{

    try {

        const {
            prompt,
            model
        } = req.body;


        console.log("IMAGE REQUEST:");
        console.log(req.body);


console.log("ENVIANDO A NVIDIA...");

const response = await fetch(
    `https://ai.api.nvidia.com/v1/genai/${model}`,
    {
        method: "POST",
        headers: {
            Authorization: `Bearer ${NIM_API_KEY}`,
            "Content-Type": "application/json",
            Accept: "application/json"
        },
        body: JSON.stringify({
            prompt: prompt,
            width: 1024,
            height: 1024,
            seed: 0,
            steps: 12
        })
    }
);

console.log("STATUS:", response.status);

const responseData = await response.json();

console.log("NVIDIA RESPONSE:");
console.log(JSON.stringify(responseData, null, 2));


        console.log("NVIDIA IMAGE RESPONSE:");
        console.log(responseData);


        res.json({
            created: Math.floor(Date.now()/1000),
            data:[
                {
                    b64_json: responseData.artifacts[0].base64
                }
            ]
        });


    } catch(error){

        console.error(
            "IMAGE ERROR FULL:",
            JSON.stringify(error.response?.data || error.message, null, 2)
        );

        res.status(500).json({
            error:error.response?.data || error.message
        });
    }

});
// Chat completions endpoint (main proxy)
app.post('/v1/chat/completions', async (req, res) => {
  try {
    const { model, messages, temperature, max_tokens, stream } = req.body;

    // Smart model selection with fallback
    let nimModel = MODEL_MAPPING[model];
    if (!nimModel) {
      try {
        await axios.post(`${NIM_API_BASE}/chat/completions`, {
          model: model,
          messages: [{ role: 'user', content: 'test' }],
          max_tokens: 1
        }, {
          headers: { 'Authorization': `Bearer ${NIM_API_KEY}`, 'Content-Type': 'application/json' },
          validateStatus: (status) => status < 500
        }).then(res => {
          if (res.status >= 200 && res.status < 300) {
            nimModel = model;
          }
        });
      } catch (e) {}

      if (!nimModel) {
        const modelLower = model.toLowerCase();
        if (modelLower.includes('gpt-4') || modelLower.includes('claude-opus') || modelLower.includes('405b')) {
          nimModel = 'meta/llama-3.1-405b-instruct';
        } else if (modelLower.includes('claude') || modelLower.includes('gemini') || modelLower.includes('70b')) {
          nimModel = 'meta/llama-3.1-70b-instruct';
        } else {
          nimModel = 'meta/llama-3.1-8b-instruct';
        }
      }
    }

    // Transform OpenAI request to NIM format
    const nimRequest = {
      model: nimModel,
      messages: messages,
      temperature: temperature || 0.6,
      max_tokens: max_tokens || 9024,
      extra_body: ENABLE_THINKING_MODE ? { chat_template_kwargs: { thinking: true } } : undefined,
      stream: stream || false
    };

    // Make request to NVIDIA NIM API
    const response = await axios.post(`${NIM_API_BASE}/chat/completions`, nimRequest, {
      headers: {
        'Authorization': `Bearer ${NIM_API_KEY}`,
        'Content-Type': 'application/json'
      },
      responseType: stream ? 'stream' : 'json'
    });

    if (stream) {
      // Handle streaming response with reasoning
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');

      let buffer = '';
      let reasoningStarted = false;

      response.data.on('data', (chunk) => {
        buffer += chunk.toString();
        const lines = buffer.split('\\n');
        buffer = lines.pop() || '';

        lines.forEach(line => {
          if (line.startsWith('data: ')) {
            if (line.includes('[DONE]')) {
              res.write(line + '\\n');
              return;
            }

            try {
              const data = JSON.parse(line.slice(6));
              if (data.choices?.[0]?.delta) {
                const reasoning = data.choices[0].delta.reasoning_content;
                const content = data.choices[0].delta.content;

                if (SHOW_REASONING) {
                  let combinedContent = '';

                  if (reasoning && !reasoningStarted) {
                    combinedContent = '<think>\\n' + reasoning;
                    reasoningStarted = true;
                  } else if (reasoning) {
                    combinedContent = reasoning;
                  }

                  if (content && reasoningStarted) {
                    combinedContent += '</think>\\n\\n' + content;
                    reasoningStarted = false;
                  } else if (content) {
                    combinedContent += content;
                  }

                  if (combinedContent) {
                    data.choices[0].delta.content = combinedContent;
                    delete data.choices[0].delta.reasoning_content;
                  }
                } else {
                  if (content) {
                    data.choices[0].delta.content = content;
                  } else {
                    data.choices[0].delta.content = '';
                  }
                  delete data.choices[0].delta.reasoning_content;
                }
              }
              res.write(`data: ${JSON.stringify(data)}\\n\\n`);
            } catch (e) {
              res.write(line + '\\n');
            }
          }
        });
      });

      response.data.on('end', () => res.end());
      response.data.on('error', (err) => {
        console.error('Stream error:', err);
        res.end();
      });
    } else {
      // Transform NIM response to OpenAI format with reasoning
      const openaiResponse = {
        id: `chatcmpl-${Date.now()}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: model,
        choices: response.data.choices.map(choice => {
          let fullContent = choice.message?.content || '';

          if (SHOW_REASONING && choice.message?.reasoning_content) {
            fullContent = '<think>\\n' + choice.message.reasoning_content + '\\n</think>\\n\\n' + fullContent;
          }

          return {
            index: choice.index,
            message: {
              role: choice.message.role,
              content: fullContent
            },
            finish_reason: choice.finish_reason
          };
        }),
        usage: response.data.usage || {
          prompt_tokens: 0,
          completion_tokens: 0,
          total_tokens: 0
        }
      };

      res.json(openaiResponse);
    }

  } catch (error) {
    console.error('Proxy error:', error.message);

    res.status(error.response?.status || 500).json({
      error: {
        message: error.message || 'Internal server error',
        type: 'invalid_request_error',
        code: error.response?.status || 500
      }
    });
  }
});

// Catch-all for unsupported endpoints
app.all('*', (req, res) => {
  res.status(404).json({
    error: {
      message: `Endpoint ${req.path} not found`,
      type: 'invalid_request_error',
      code: 404
    }
  });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`OpenAI to NVIDIA NIM Proxy running on port ${PORT}`);
  console.log(`Health check: http://localhost:${PORT}/health`);
  console.log(`Reasoning display: ${SHOW_REASONING ? 'ENABLED' : 'DISABLED'}`);
  console.log(`Thinking mode: ${ENABLE_THINKING_MODE ? 'ENABLED' : 'DISABLED'}`);
});
(END)
        type: 'invalid_request_error',
        code: error.response?.status || 500
      }
    });
  }
});

// Catch-all for unsupported endpoints
app.all('*', (req, res) => {
  res.status(404).json({
    error: {
      message: `Endpoint ${req.path} not found`,
      type: 'invalid_request_error',
      code: 404
    }
  });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`OpenAI to NVIDIA NIM Proxy running on port ${PORT}`);
  console.log(`Health check: http://localhost:${PORT}/health`);
  console.log(`Reasoning display: ${SHOW_REASONING ? 'ENABLED' : 'DISABLED'}`);
  console.log(`Thinking mode: ${ENABLE_THINKING_MODE ? 'ENABLED' : 'DISABLED'}`);
});
