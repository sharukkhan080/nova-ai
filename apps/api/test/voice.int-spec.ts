import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ConfigService } from '@nestjs/config';
import { SarvamService } from '../src/voice/sarvam.service.js';
import {
  type BrowserClient,
  createTestApp,
  registerUser,
  type TestApp,
} from './support/test-app.js';

const KEY = 'sarvam-test-key-123';
const WAV = Buffer.from('RIFF....WAVEfmt fake-audio');

/** A stand-in for Sarvam's REST API: records what it received. */
function startSarvam() {
  const seen: { path: string; key: string; body: string; type: string }[] = [];
  const read = (req: IncomingMessage) =>
    new Promise<string>((resolve) => {
      const parts: Buffer[] = [];
      req.on('data', (c: Buffer) => parts.push(c));
      req.on('end', () => resolve(Buffer.concat(parts).toString('latin1')));
    });
  const http: Server = createServer((req, res) => {
    void (async () => {
      const body = await read(req);
      seen.push({
        path: req.url ?? '',
        key: String(req.headers['api-subscription-key'] ?? ''),
        body,
        type: String(req.headers['content-type'] ?? ''),
      });
      res.setHeader('content-type', 'application/json');
      if (req.url === '/speech-to-text') {
        res.end(
          JSON.stringify({
            transcript: ' Kal subah dentist ko call karna hai ',
            language_code: 'hi-IN',
          }),
        );
      } else if (req.url === '/text-to-speech') {
        res.end(JSON.stringify({ request_id: 'r1', audios: [WAV.toString('base64')] }));
      } else {
        res.statusCode = 404;
        res.end('{}');
      }
    })();
  });
  return { http, seen };
}

describe('Cloud voice (Sarvam AI, integration, real PostgreSQL)', () => {
  let t: TestApp;
  let sarvam: ReturnType<typeof startSarvam>;
  let client: BrowserClient;

  beforeAll(async () => {
    sarvam = startSarvam();
    await new Promise<void>((resolve) => sarvam.http.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(sarvam.http.address() as AddressInfo).port}`;
    const values: Record<string, unknown> = {
      SARVAM_API_KEY: KEY,
      SARVAM_BASE_URL: baseUrl,
      SARVAM_STT_MODEL: 'saaras:v3',
      SARVAM_STT_MODE: 'transcribe',
      SARVAM_TTS_MODEL: 'bulbul:v3',
      SARVAM_TTS_SPEAKER: 'shubh',
    };
    const config = { get: (k: string) => values[k] } as unknown as ConfigService as never;
    t = await createTestApp({ sarvam: new SarvamService(config) });
  });

  beforeEach(async () => {
    await t.reset();
    sarvam.seen.length = 0;
    client = (await registerUser(t.app)).client;
  });

  afterAll(async () => {
    await t.close();
    await new Promise<void>((resolve) => sarvam.http.close(() => resolve()));
  });

  const conversation = async (privacyMode: 'cloud_allowed' | 'local_only') => {
    const body =
      privacyMode === 'cloud_allowed'
        ? { privacyMode, provider: 'anthropic', model: 'claude-opus-5-5' }
        : { privacyMode, provider: 'ollama', model: 'llama3.2:test' };
    const res = await client.post('/api/conversations', body);
    return res.body.conversation as { id: string };
  };

  const audio = {
    field: 'audio',
    data: Buffer.from('fake-webm-audio'),
    filename: 'turn.webm',
    contentType: 'audio/webm',
  };

  it('reports whether cloud voice is set up, never the key', async () => {
    const res = await client.get('/api/voice/cloud');
    expect(res.body).toEqual({
      sarvam: {
        enabled: true,
        speakers: expect.arrayContaining(['shubh']),
        defaultSpeaker: 'shubh',
      },
    });
    expect(JSON.stringify(res.body)).not.toContain(KEY);
  });

  it('transcribes a turn in a cloud-allowed conversation (language auto-detected)', async () => {
    const c = await conversation('cloud_allowed');
    const res = await client.upload('/api/voice/transcribe', audio, { conversationId: c.id });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ text: 'Kal subah dentist ko call karna hai', language: 'hi-IN' });
    const call = sarvam.seen[0];
    expect(call.path).toBe('/speech-to-text');
    expect(call.key).toBe(KEY);
    expect(call.type).toMatch(/^multipart\/form-data/);
    expect(call.body).toContain('fake-webm-audio');
    expect(call.body).toMatch(/name="model"\r\n\r\nsaaras:v3/);
    expect(call.body).toMatch(/name="language_code"\r\n\r\nunknown/);
  });

  it('speaks a reply as WAV audio', async () => {
    const c = await conversation('cloud_allowed');
    const res = await client
      .post('/api/voice/speak', {
        conversationId: c.id,
        text: 'Namaste! Your reminder is set.',
        speaker: 'ritu',
      })
      .then((r) => r);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^audio\/wav/);
    expect(Buffer.from(res.body as Buffer).equals(WAV)).toBe(true);
    const sent = JSON.parse(sarvam.seen[0].body) as Record<string, unknown>;
    expect(sent).toMatchObject({
      text: 'Namaste! Your reminder is set.',
      speaker: 'ritu',
      model: 'bulbul:v3',
      language_code: 'en-IN',
    });
  });

  it('accepts a new conversation the user set to cloud-allowed (not created yet)', async () => {
    const res = await client.upload('/api/voice/transcribe', audio, {
      conversationId: 'draft-cloud',
    });
    expect(res.status).toBe(200);
    expect(res.body.text).toBe('Kal subah dentist ko call karna hai');
    const spoken = await client.post('/api/voice/speak', {
      conversationId: 'draft-cloud',
      text: 'Yes?',
    });
    expect(spoken.status).toBe(200);
  });

  it('never sends a local-only conversation’s voice, or another user’s, to the cloud', async () => {
    const local = await conversation('local_only');
    const refused = await client.upload('/api/voice/transcribe', audio, {
      conversationId: local.id,
    });
    expect(refused.status).toBe(403);
    const quiet = await client.post('/api/voice/speak', {
      conversationId: local.id,
      text: 'Hello',
    });
    expect(quiet.status).toBe(403);

    const mine = await conversation('cloud_allowed');
    const other = (await registerUser(t.app)).client;
    const stolen = await other.upload('/api/voice/transcribe', audio, { conversationId: mine.id });
    expect(stolen.status).toBe(404);
    expect(sarvam.seen).toEqual([]);
  });

  it('refuses missing or non-audio uploads', async () => {
    const c = await conversation('cloud_allowed');
    const text = await client.upload(
      '/api/voice/transcribe',
      { ...audio, contentType: 'text/plain', filename: 'x.txt' },
      { conversationId: c.id },
    );
    expect(text.status).toBe(400);
    expect(sarvam.seen).toEqual([]);
  });
});
