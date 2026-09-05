import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GroqLlmProvider, type GroqChatClient } from './groq-llm-provider.service';
import type { LlmProvider } from '../types/llm-provider.types';

class FakeGroqClient implements GroqChatClient {
  public lastParams: Parameters<GroqChatClient['chat']['completions']['create']>[0] | undefined;

  chat = {
    completions: {
      create: async (
        params: Parameters<GroqChatClient['chat']['completions']['create']>[0],
      ): Promise<{ choices: Array<{ message: { content: string | null } }> }> => {
        this.lastParams = params;
        return typeof this.response === 'function' ? this.response() : this.response;
      },
    },
  };

  constructor(
    private readonly response:
      | { choices: Array<{ message: { content: string | null } }> }
      | (() => Promise<{ choices: Array<{ message: { content: string | null } }> }>),
  ) {}
}

class RejectingGroqClient implements GroqChatClient {
  chat = {
    completions: {
      create: async (): Promise<{ choices: Array<{ message: { content: string | null } }> }> => {
        throw new Error('super secret upstream detail xyz123');
      },
    },
  };
}

// --- 1. Implements LlmProvider ----------------------------------------------

test('1. GroqLlmProvider implements the LlmProvider interface', () => {
  const provider: LlmProvider = new GroqLlmProvider(new FakeGroqClient({ choices: [{ message: { content: '{}' } }] }));
  assert.strictEqual(typeof provider.complete, 'function');
});

// --- 2. Successful response becomes {raw} -----------------------------------

test('2. a successful client response becomes { raw: <text> }, nothing else', async () => {
  const client = new FakeGroqClient({
    choices: [{ message: { content: '{"strategy":"NONE","lineItems":[],"explanation":"test"}' } }],
    // Simulate realistic extra fields a real Groq response carries — usage
    // stats, model/system fingerprint — that must never leak beyond `raw`.
    usage: { prompt_tokens: 10, completion_tokens: 5 },
    model: 'openai/gpt-oss-120b',
  } as never);
  const provider = new GroqLlmProvider(client);

  const result = await provider.complete({ systemPrompt: 'system', userPrompt: 'user' });

  assert.deepStrictEqual(result, { raw: '{"strategy":"NONE","lineItems":[],"explanation":"test"}' });
  assert.deepStrictEqual(Object.keys(result), ['raw']);
});

test('2b. the system prompt and user prompt are forwarded as system/user chat messages, unchanged', async () => {
  const client = new FakeGroqClient({ choices: [{ message: { content: '{}' } }] });
  const provider = new GroqLlmProvider(client);

  await provider.complete({ systemPrompt: 'be careful', userPrompt: 'the context json' });

  assert.deepStrictEqual(client.lastParams?.messages, [
    { role: 'system', content: 'be careful' },
    { role: 'user', content: 'the context json' },
  ]);
});

test('2c. the model requests JSON output without relying on it as a security boundary', async () => {
  const client = new FakeGroqClient({ choices: [{ message: { content: '{}' } }] });
  const provider = new GroqLlmProvider(client);

  await provider.complete({ systemPrompt: 's', userPrompt: 'u' });

  assert.deepStrictEqual(client.lastParams?.response_format, { type: 'json_object' });
  assert.strictEqual(client.lastParams?.model, 'openai/gpt-oss-120b');
});

test('2d. an explicit model override is honored', async () => {
  const client = new FakeGroqClient({ choices: [{ message: { content: '{}' } }] });
  const provider = new GroqLlmProvider(client, 'openai/gpt-oss-20b');

  await provider.complete({ systemPrompt: 's', userPrompt: 'u' });

  assert.strictEqual(client.lastParams?.model, 'openai/gpt-oss-20b');
});

// --- 3. API/provider failure propagates as an error -------------------------

test('3. a client rejection propagates as an error out of complete()', async () => {
  const provider = new GroqLlmProvider(new RejectingGroqClient());

  await assert.rejects(() => provider.complete({ systemPrompt: 's', userPrompt: 'u' }), /super secret upstream detail xyz123/);
});

test('3b. a response with no message content is treated as a failure, not a silent empty proposal', async () => {
  const client = new FakeGroqClient({ choices: [{ message: { content: null } }] });
  const provider = new GroqLlmProvider(client);

  await assert.rejects(() => provider.complete({ systemPrompt: 's', userPrompt: 'u' }));
});

test('3c. a response with no choices at all is treated as a failure', async () => {
  const client = new FakeGroqClient({ choices: [] });
  const provider = new GroqLlmProvider(client);

  await assert.rejects(() => provider.complete({ systemPrompt: 's', userPrompt: 'u' }));
});
