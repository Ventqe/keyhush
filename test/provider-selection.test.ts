import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canSelectProvider,
  createDefaultConfig,
  getActiveModel,
  withModel,
  withProvider,
} from '../src/config/config.js';
import {
  MORE_CLOUD_PROVIDER_IDS,
  OLLAMA_BASE_URL,
  POPULAR_PROVIDER_IDS,
  PROVIDER_IDS,
  PROVIDERS,
  baseUrlForProvider,
  hostOf,
  isLocalProvider,
  isProviderId,
  joinUrl,
  parseProviderId,
  validateCustomBaseUrl,
} from '../src/providers/catalog.js';

test('the provider catalog lists all twenty-seven providers with safe endpoints', () => {
  assert.deepEqual(
    [...PROVIDER_IDS],
    [
      'openai',
      'anthropic',
      'gemini',
      'groq',
      'openrouter',
      'deepseek',
      'mistral',
      'xai',
      'together',
      'cerebras',
      'qwen',
      'perplexity',
      'cohere',
      'fireworks',
      'deepinfra',
      'novita',
      'hyperbolic',
      'sambanova',
      'nvidia',
      'zai',
      'moonshot',
      'minimax',
      'siliconflow',
      'ollama',
      'lmstudio',
      'llamacpp',
      'custom',
    ],
  );

  const menuIds = [...POPULAR_PROVIDER_IDS, ...MORE_CLOUD_PROVIDER_IDS];
  assert.equal(new Set(menuIds).size, menuIds.length);
  assert.equal(menuIds.length, 23);
  assert.equal(POPULAR_PROVIDER_IDS.length, 9);
  assert.ok(POPULAR_PROVIDER_IDS.length + 3 <= 12, 'main init menu stays short');
  for (const id of PROVIDER_IDS) {
    if (id === 'ollama' || id === 'lmstudio' || id === 'llamacpp' || id === 'custom') continue;
    assert.ok(menuIds.includes(id), `${id} must appear in an init cloud group`);
  }
  for (const id of [...POPULAR_PROVIDER_IDS, ...MORE_CLOUD_PROVIDER_IDS]) {
    assert.ok(PROVIDER_IDS.includes(id), `${id} must be a provider id`);
  }

  for (const id of PROVIDER_IDS) {
    const meta = PROVIDERS[id];
    assert.equal(meta.id, id);
    assert.ok(meta.label.length > 0);
    assert.ok(meta.description.length > 0);
    assert.ok(meta.docsUrl.startsWith('https://'));
    assert.ok(!(meta.requiresKey && meta.keyOptional));
    if (id === 'ollama' || id === 'lmstudio' || id === 'llamacpp') {
      assert.deepEqual([...meta.apiKeyEnvVars], []);
      assert.equal(meta.requiresKey, false);
      assert.equal(meta.keyOptional, false);
      assert.equal(isLocalProvider(id), true);
      assert.match(meta.baseUrl ?? '', /^http:\/\/localhost:\d+/);
    } else if (id === 'custom') {
      assert.deepEqual([...meta.apiKeyEnvVars], ['KEYHUSH_CUSTOM_API_KEY']);
      assert.equal(meta.requiresKey, false);
      assert.equal(meta.keyOptional, true);
      assert.equal(meta.baseUrl, undefined);
      assert.equal(isLocalProvider(id), false);
    } else {
      assert.equal(meta.requiresKey, true);
      assert.ok(meta.baseUrl?.startsWith('https://'), `${id} must use HTTPS`);
      assert.equal(meta.apiKeyEnvVars[0], `KEYHUSH_${id.toUpperCase()}_API_KEY`);
      assert.equal(meta.apiKeyEnvVars.length, 2);
      assert.equal(isLocalProvider(id), false);
    }
  }
});

test('verified default models and access labels match the documented providers', () => {
  assert.equal(PROVIDERS.openai.defaultModel, 'gpt-6-luna');
  assert.equal(PROVIDERS.anthropic.defaultModel, 'claude-haiku-5-5');
  assert.equal(PROVIDERS.gemini.defaultModel, 'gemini-3.5-flash-lite');
  assert.equal(PROVIDERS.groq.defaultModel, 'openai/gpt-oss-120b');
  assert.equal(PROVIDERS.openrouter.defaultModel, 'openrouter/free');
  assert.equal(PROVIDERS.deepseek.defaultModel, 'deepseek-flash');
  assert.equal(PROVIDERS.mistral.defaultModel, 'mistral-small-latest');
  assert.equal(PROVIDERS.xai.defaultModel, 'grok-4.7');
  assert.equal(PROVIDERS.together.defaultModel, 'MiniMaxAI/MiniMax-M3.1-Flash');
  assert.equal(PROVIDERS.cerebras.defaultModel, 'qwen-3.8-27b');
  assert.equal(PROVIDERS.qwen.defaultModel, 'qwen4-max');
  assert.equal(PROVIDERS.perplexity.defaultModel, 'perplexity/sonar');
  assert.equal(PROVIDERS.cohere.defaultModel, 'command-a-plus-05-2026');
  assert.equal(PROVIDERS.fireworks.defaultModel, 'accounts/fireworks/models/glm-5p3-flash');
  assert.equal(PROVIDERS.deepinfra.defaultModel, 'deepseek-ai/DeepSeek-V4-Flash-0731');
  assert.equal(PROVIDERS.novita.defaultModel, 'deepseek/deepseek-v4.1-flash');
  assert.equal(PROVIDERS.hyperbolic.defaultModel, 'glm-5.3-flash');
  assert.equal(PROVIDERS.sambanova.defaultModel, 'MiniMax-M3.1-Flash');
  assert.equal(PROVIDERS.nvidia.defaultModel, 'nvidia/nemotron-3-ultra-550b-a55b');
  assert.equal(PROVIDERS.zai.defaultModel, 'glm-5.4');
  assert.equal(PROVIDERS.moonshot.defaultModel, 'kimi-k3.1-pro');
  assert.equal(PROVIDERS.minimax.defaultModel, 'MiniMax-M4');
  assert.equal(PROVIDERS.siliconflow.defaultModel, 'deepseek-ai/DeepSeek-V4-Flash');
  assert.equal(PROVIDERS.ollama.defaultModel, undefined);
  assert.equal(PROVIDERS.lmstudio.defaultModel, undefined);
  assert.equal(PROVIDERS.llamacpp.defaultModel, undefined);
  assert.equal(PROVIDERS.custom.defaultModel, undefined);

  assert.match(PROVIDERS.openai.access, /paid/i);
  assert.match(PROVIDERS.anthropic.access, /no free tier/i);
  assert.match(PROVIDERS.gemini.access, /free tier/i);
  assert.match(PROVIDERS.groq.access, /free plan/i);
  assert.match(PROVIDERS.openrouter.access, /free models/i);
  assert.match(PROVIDERS.deepseek.access, /paid/i);
  assert.match(PROVIDERS.mistral.access, /paid/i);
  assert.match(PROVIDERS.xai.access, /paid/i);
  assert.match(PROVIDERS.together.access, /paid/i);
  assert.match(PROVIDERS.cerebras.access, /paid/i);
  assert.match(PROVIDERS.qwen.access, /paid/i);
  assert.match(PROVIDERS.perplexity.access, /paid/i);
  assert.match(PROVIDERS.cohere.access, /free trial/i);
  assert.match(PROVIDERS.fireworks.access, /paid/i);
  assert.match(PROVIDERS.deepinfra.access, /paid/i);
  assert.match(PROVIDERS.novita.access, /paid/i);
  assert.match(PROVIDERS.hyperbolic.access, /paid/i);
  assert.match(PROVIDERS.sambanova.access, /free tier/i);
  assert.match(PROVIDERS.nvidia.access, /free/i);
  assert.match(PROVIDERS.zai.access, /paid/i);
  assert.match(PROVIDERS.moonshot.access, /paid/i);
  assert.match(PROVIDERS.minimax.access, /paid/i);
  assert.match(PROVIDERS.siliconflow.access, /paid/i);
  assert.match(PROVIDERS.ollama.access, /no key/i);
  assert.match(PROVIDERS.lmstudio.access, /no key/i);
  assert.match(PROVIDERS.llamacpp.access, /no key/i);
  assert.match(PROVIDERS.custom.access, /key optional/i);

  assert.equal(OLLAMA_BASE_URL, 'http://localhost:11434');
  assert.equal(PROVIDERS.openai.baseUrl, 'https://api.openai.com/v1');
  assert.equal(PROVIDERS.anthropic.baseUrl, 'https://api.anthropic.com');
  assert.equal(PROVIDERS.gemini.baseUrl, 'https://generativelanguage.googleapis.com/v1beta');
  assert.equal(PROVIDERS.groq.baseUrl, 'https://api.groq.com/openai/v1');
  assert.equal(PROVIDERS.openrouter.baseUrl, 'https://openrouter.ai/api/v1');
  assert.equal(PROVIDERS.deepseek.baseUrl, 'https://api.deepseek.com');
  assert.equal(PROVIDERS.mistral.baseUrl, 'https://api.mistral.ai/v1');
  assert.equal(PROVIDERS.xai.baseUrl, 'https://api.x.ai/v1');
  assert.equal(PROVIDERS.together.baseUrl, 'https://api.together.ai/v1');
  assert.equal(PROVIDERS.cerebras.baseUrl, 'https://api.cerebras.ai/v1');
  assert.equal(PROVIDERS.qwen.baseUrl, 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1');
  assert.equal(PROVIDERS.perplexity.baseUrl, 'https://api.perplexity.ai/orchestrator/v1');
  assert.equal(PROVIDERS.cohere.baseUrl, 'https://api.cohere.com');
  assert.equal(PROVIDERS.fireworks.baseUrl, 'https://api.fireworks.ai/inference/v1');
  assert.equal(PROVIDERS.deepinfra.baseUrl, 'https://api.deepinfra.com/v1/openai');
  assert.equal(PROVIDERS.novita.baseUrl, 'https://api.novita.ai/openai/v1');
  assert.equal(PROVIDERS.hyperbolic.baseUrl, 'https://api.hyperbolic.ai/inference/v1');
  assert.equal(PROVIDERS.sambanova.baseUrl, 'https://api.sambanova.ai/v1');
  assert.equal(PROVIDERS.nvidia.baseUrl, 'https://integrate.api.nvidia.com/v1');
  assert.equal(PROVIDERS.zai.baseUrl, 'https://api.z.ai/api/paas/v4');
  assert.equal(PROVIDERS.moonshot.baseUrl, 'https://api.moonshot.ai/v1');
  assert.equal(PROVIDERS.minimax.baseUrl, 'https://api.minimax.io/v1');
  assert.equal(PROVIDERS.siliconflow.baseUrl, 'https://api.siliconflow.com/v1');
  assert.equal(PROVIDERS.ollama.baseUrl, 'http://localhost:11434');
  assert.equal(PROVIDERS.lmstudio.baseUrl, 'http://localhost:1234/v1');
  assert.equal(PROVIDERS.llamacpp.baseUrl, 'http://localhost:8080/v1');

  assert.deepEqual([...PROVIDERS.deepseek.apiKeyEnvVars], ['KEYHUSH_DEEPSEEK_API_KEY', 'DEEPSEEK_API_KEY']);
  assert.deepEqual([...PROVIDERS.mistral.apiKeyEnvVars], ['KEYHUSH_MISTRAL_API_KEY', 'MISTRAL_API_KEY']);
  assert.deepEqual([...PROVIDERS.xai.apiKeyEnvVars], ['KEYHUSH_XAI_API_KEY', 'XAI_API_KEY']);
  assert.deepEqual([...PROVIDERS.together.apiKeyEnvVars], ['KEYHUSH_TOGETHER_API_KEY', 'TOGETHER_API_KEY']);
  assert.deepEqual([...PROVIDERS.cerebras.apiKeyEnvVars], ['KEYHUSH_CEREBRAS_API_KEY', 'CEREBRAS_API_KEY']);
  assert.deepEqual([...PROVIDERS.qwen.apiKeyEnvVars], ['KEYHUSH_QWEN_API_KEY', 'DASHSCOPE_API_KEY']);
  assert.deepEqual([...PROVIDERS.perplexity.apiKeyEnvVars], ['KEYHUSH_PERPLEXITY_API_KEY', 'PERPLEXITY_API_KEY']);
  assert.deepEqual([...PROVIDERS.cohere.apiKeyEnvVars], ['KEYHUSH_COHERE_API_KEY', 'COHERE_API_KEY']);
  assert.deepEqual([...PROVIDERS.fireworks.apiKeyEnvVars], ['KEYHUSH_FIREWORKS_API_KEY', 'FIREWORKS_API_KEY']);
  assert.deepEqual([...PROVIDERS.deepinfra.apiKeyEnvVars], ['KEYHUSH_DEEPINFRA_API_KEY', 'DEEPINFRA_API_KEY']);
  assert.deepEqual([...PROVIDERS.novita.apiKeyEnvVars], ['KEYHUSH_NOVITA_API_KEY', 'NOVITA_API_KEY']);
  assert.deepEqual([...PROVIDERS.hyperbolic.apiKeyEnvVars], ['KEYHUSH_HYPERBOLIC_API_KEY', 'HYPERBOLIC_API_KEY']);
  assert.deepEqual([...PROVIDERS.sambanova.apiKeyEnvVars], ['KEYHUSH_SAMBANOVA_API_KEY', 'SAMBANOVA_API_KEY']);
  assert.deepEqual([...PROVIDERS.nvidia.apiKeyEnvVars], ['KEYHUSH_NVIDIA_API_KEY', 'NVIDIA_API_KEY']);
  assert.deepEqual([...PROVIDERS.zai.apiKeyEnvVars], ['KEYHUSH_ZAI_API_KEY', 'ZAI_API_KEY']);
  assert.deepEqual([...PROVIDERS.moonshot.apiKeyEnvVars], ['KEYHUSH_MOONSHOT_API_KEY', 'MOONSHOT_API_KEY']);
  assert.deepEqual([...PROVIDERS.minimax.apiKeyEnvVars], ['KEYHUSH_MINIMAX_API_KEY', 'MINIMAX_API_KEY']);
  assert.deepEqual([...PROVIDERS.siliconflow.apiKeyEnvVars], ['KEYHUSH_SILICONFLOW_API_KEY', 'SILICONFLOW_API_KEY']);
});

test('parseProviderId accepts ids, case variants and friendly aliases', () => {
  assert.equal(parseProviderId('openai'), 'openai');
  assert.equal(parseProviderId('  Groq  '), 'groq');
  assert.equal(parseProviderId('Google'), 'gemini');
  assert.equal(parseProviderId('claude'), 'anthropic');
  assert.equal(parseProviderId('local'), 'ollama');
  assert.equal(parseProviderId('openai-compatible'), 'custom');
  assert.equal(parseProviderId('openai_compatible'), 'custom');
  assert.equal(parseProviderId('gemini'), 'gemini');
  assert.equal(parseProviderId('deepseek'), 'deepseek');
  assert.equal(parseProviderId('Mistral'), 'mistral');
  assert.equal(parseProviderId('grok'), 'xai');
  assert.equal(parseProviderId('x-ai'), 'xai');
  assert.equal(parseProviderId('together-ai'), 'together');
  assert.equal(parseProviderId('together_ai'), 'together');
  assert.equal(parseProviderId('lm-studio'), 'lmstudio');
  assert.equal(parseProviderId('lm_studio'), 'lmstudio');
  assert.equal(parseProviderId('llama.cpp'), 'llamacpp');
  assert.equal(parseProviderId('llama-cpp'), 'llamacpp');
  assert.equal(parseProviderId('llama_cpp'), 'llamacpp');
  assert.equal(parseProviderId('llama'), 'llamacpp');
  assert.equal(parseProviderId('pplx'), 'perplexity');
  assert.equal(parseProviderId('dashscope'), 'qwen');
  assert.equal(parseProviderId('alibaba'), 'qwen');
  assert.equal(parseProviderId('z-ai'), 'zai');
  assert.equal(parseProviderId('glm'), 'zai');
  assert.equal(parseProviderId('kimi'), 'moonshot');
  assert.equal(parseProviderId('nim'), 'nvidia');
  assert.equal(parseProviderId('nvidia-nim'), 'nvidia');
  assert.equal(parseProviderId('fireworks-ai'), 'fireworks');
  assert.equal(parseProviderId('novita-ai'), 'novita');
  assert.equal(parseProviderId('silicon-flow'), 'siliconflow');
  assert.equal(parseProviderId(''), null);
  assert.equal(parseProviderId('mystery'), null);
  assert.equal(isProviderId('ollama'), true);
  assert.equal(isProviderId('lmstudio'), true);
  assert.equal(isProviderId('llamacpp'), true);
  assert.equal(isProviderId('deepseek'), true);
  assert.equal(isProviderId('perplexity'), true);
  assert.equal(isProviderId('cohere'), true);
  assert.equal(isProviderId('qwen'), true);
  assert.equal(isProviderId('Ollama'), false);
});

test('validateCustomBaseUrl accepts HTTPS and loopback HTTP, and normalizes trailing slashes', () => {
  const valid: Array<[string, string]> = [
    ['https://api.example.com/v1', 'https://api.example.com/v1'],
    ['https://api.example.com/v1///', 'https://api.example.com/v1'],
    ['https://api.example.com', 'https://api.example.com'],
    ['https://api.example.com/', 'https://api.example.com'],
    ['HTTPS://API.Example.com/v1/', 'https://api.example.com/v1'],
    ['http://localhost:11434/v1', 'http://localhost:11434/v1'],
    ['http://127.0.0.1:8000/v1', 'http://127.0.0.1:8000/v1'],
    ['http://[::1]:8080/v1/', 'http://[::1]:8080/v1'],
  ];
  for (const [input, expected] of valid) {
    const result = validateCustomBaseUrl(input);
    assert.equal(result.ok, true, `expected valid: ${input}`);
    if (result.ok) assert.equal(result.url, expected);
  }
});

test('validateCustomBaseUrl rejects unsafe or sloppy URLs without echoing secrets', () => {
  const invalid = [
    '',
    '   ',
    'not a url',
    'api.example.com/v1',
    'ftp://example.com/v1',
    'http://api.example.com/v1',
    'http://localhost.evil.com/v1',
    'http://127.0.0.1.evil.com/v1',
    'https://example.com/v1?key=abc',
    'https://example.com/v1#frag',
    'https://user:hunter2@example.com/v1',
  ];
  for (const input of invalid) {
    const result = validateCustomBaseUrl(input);
    assert.equal(result.ok, false, `expected invalid: ${input}`);
    if (!result.ok) assert.ok(!result.error.includes('hunter2'));
  }
});

test('joinUrl, hostOf and baseUrlForProvider build safe endpoint strings', () => {
  assert.equal(joinUrl('https://api.example.com/v1/', '/models'), 'https://api.example.com/v1/models');
  assert.equal(joinUrl('https://api.example.com/v1', 'chat/completions'), 'https://api.example.com/v1/chat/completions');
  assert.equal(hostOf('https://api.example.com/v1/chat?key=hidden'), 'api.example.com');
  assert.equal(hostOf('not a url'), 'the provider');
  assert.equal(baseUrlForProvider('openai'), 'https://api.openai.com/v1');
  assert.equal(baseUrlForProvider('custom'), null);
  assert.equal(baseUrlForProvider('custom', 'https://gw.example.com/v1'), 'https://gw.example.com/v1');
  assert.equal(baseUrlForProvider('ollama'), 'http://localhost:11434');
  assert.equal(baseUrlForProvider('lmstudio'), 'http://localhost:1234/v1');
  assert.equal(baseUrlForProvider('llamacpp'), 'http://localhost:8080/v1');
  assert.equal(baseUrlForProvider('deepseek'), 'https://api.deepseek.com');
  assert.equal(baseUrlForProvider('mistral'), 'https://api.mistral.ai/v1');
  assert.equal(baseUrlForProvider('xai'), 'https://api.x.ai/v1');
  assert.equal(baseUrlForProvider('together'), 'https://api.together.ai/v1');
  assert.equal(baseUrlForProvider('cerebras'), 'https://api.cerebras.ai/v1');
  assert.equal(baseUrlForProvider('qwen'), 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1');
  assert.equal(baseUrlForProvider('perplexity'), 'https://api.perplexity.ai/orchestrator/v1');
  assert.equal(baseUrlForProvider('cohere'), 'https://api.cohere.com');
  assert.equal(baseUrlForProvider('fireworks'), 'https://api.fireworks.ai/inference/v1');
  assert.equal(baseUrlForProvider('deepinfra'), 'https://api.deepinfra.com/v1/openai');
  assert.equal(baseUrlForProvider('novita'), 'https://api.novita.ai/openai/v1');
  assert.equal(baseUrlForProvider('hyperbolic'), 'https://api.hyperbolic.ai/inference/v1');
  assert.equal(baseUrlForProvider('sambanova'), 'https://api.sambanova.ai/v1');
  assert.equal(baseUrlForProvider('nvidia'), 'https://integrate.api.nvidia.com/v1');
  assert.equal(baseUrlForProvider('zai'), 'https://api.z.ai/api/paas/v4');
  assert.equal(baseUrlForProvider('moonshot'), 'https://api.moonshot.ai/v1');
  assert.equal(baseUrlForProvider('minimax'), 'https://api.minimax.io/v1');
  assert.equal(baseUrlForProvider('siliconflow'), 'https://api.siliconflow.com/v1');
});

test('switching providers sets defaults and keeps each provider model separate', () => {
  let config = createDefaultConfig();
  assert.equal(config.provider, 'openai');

  for (const id of [
    'openai',
    'anthropic',
    'gemini',
    'groq',
    'openrouter',
    'deepseek',
    'mistral',
    'xai',
    'together',
    'cerebras',
    'qwen',
    'perplexity',
    'cohere',
    'fireworks',
    'deepinfra',
    'novita',
    'hyperbolic',
    'sambanova',
    'nvidia',
    'zai',
    'moonshot',
    'minimax',
    'siliconflow',
  ] as const) {
    config = withProvider(config, id);
    assert.equal(config.provider, id);
    assert.equal(getActiveModel(config), PROVIDERS[id].defaultModel);
  }

  config = withProvider(config, 'openrouter');
  config = withModel(config, 'my/custom-model');
  assert.equal(getActiveModel(config), 'my/custom-model');

  const openai = withProvider(config, 'openai');
  assert.equal(getActiveModel(openai), 'gpt-6-luna');

  const router = withProvider(openai, 'openrouter');
  assert.equal(getActiveModel(router), 'my/custom-model');

  const groq = withProvider(router, 'groq');
  assert.equal(getActiveModel(groq), 'openai/gpt-oss-120b');

  const deepseek = withProvider(groq, 'deepseek');
  assert.equal(getActiveModel(deepseek), 'deepseek-flash');
  const mistral = withProvider(deepseek, 'mistral');
  assert.equal(getActiveModel(mistral), 'mistral-small-latest');
  const xai = withProvider(mistral, 'xai');
  assert.equal(getActiveModel(xai), 'grok-4.7');
  const together = withProvider(xai, 'together');
  assert.equal(getActiveModel(together), 'MiniMaxAI/MiniMax-M3.1-Flash');
  const cerebras = withProvider(together, 'cerebras');
  assert.equal(getActiveModel(cerebras), 'qwen-3.8-27b');
});

test('switching to custom needs a saved base URL and model; local providers need a saved model', () => {
  const base = createDefaultConfig();
  assert.equal(canSelectProvider(base, 'openai').ok, true);
  assert.equal(canSelectProvider(base, 'groq').ok, true);
  assert.equal(canSelectProvider(base, 'deepseek').ok, true);
  assert.equal(canSelectProvider(base, 'mistral').ok, true);
  assert.equal(canSelectProvider(base, 'xai').ok, true);
  assert.equal(canSelectProvider(base, 'together').ok, true);
  assert.equal(canSelectProvider(base, 'cerebras').ok, true);
  assert.equal(canSelectProvider(base, 'qwen').ok, true);
  assert.equal(canSelectProvider(base, 'perplexity').ok, true);
  assert.equal(canSelectProvider(base, 'cohere').ok, true);
  assert.equal(canSelectProvider(base, 'fireworks').ok, true);
  assert.equal(canSelectProvider(base, 'deepinfra').ok, true);
  assert.equal(canSelectProvider(base, 'novita').ok, true);
  assert.equal(canSelectProvider(base, 'hyperbolic').ok, true);
  assert.equal(canSelectProvider(base, 'sambanova').ok, true);
  assert.equal(canSelectProvider(base, 'nvidia').ok, true);
  assert.equal(canSelectProvider(base, 'zai').ok, true);
  assert.equal(canSelectProvider(base, 'moonshot').ok, true);
  assert.equal(canSelectProvider(base, 'minimax').ok, true);
  assert.equal(canSelectProvider(base, 'siliconflow').ok, true);

  const custom = withProvider(base, 'custom');
  assert.equal(getActiveModel(custom), null);
  assert.equal(canSelectProvider(custom, 'custom').ok, false);

  const customWithModel = withModel(custom, 'local-llm');
  assert.equal(canSelectProvider(customWithModel, 'custom').ok, false);

  const ready = { ...customWithModel, customBaseUrl: 'https://gw.example.com/v1' };
  assert.equal(canSelectProvider(ready, 'custom').ok, true);
  assert.equal(getActiveModel(ready), 'local-llm');

  for (const local of ['ollama', 'lmstudio', 'llamacpp'] as const) {
    const bare = withProvider(base, local);
    assert.equal(getActiveModel(bare), null);
    assert.equal(canSelectProvider(bare, local).ok, false);
    const withLocalModel = withProvider(base, local, 'local-model');
    assert.equal(canSelectProvider(withLocalModel, local).ok, true);
    assert.equal(getActiveModel(withLocalModel), 'local-model');
  }
});

test('a provider switch does not carry another provider model or overwrite saved ones', () => {
  let config = createDefaultConfig();
  config = withModel(config, 'gpt-test');
  config = withProvider(config, 'groq');
  config = withModel(config, 'groq-test');
  config = withProvider(config, 'openai');
  assert.equal(getActiveModel(config), 'gpt-test');
  assert.equal(config.models.groq, 'groq-test');
  assert.equal(config.models.anthropic, 'claude-haiku-5-5');
});
