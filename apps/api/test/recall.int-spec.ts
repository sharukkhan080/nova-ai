import { conversationSummarySchema } from '@nova/shared';
import { ActionsService } from '../src/actions/actions.service.js';
import { RecallService } from '../src/recall/recall.service.js';
import { ScriptedProvider } from './support/scripted-provider.js';
import {
  type BrowserClient,
  createTestApp,
  FixedClock,
  registerUser,
  type TestApp,
} from './support/test-app.js';

/**
 * A deterministic stand-in for the local embedding model: words are hashed into
 * a fixed-size vector, so texts sharing words are "similar". Enough to prove
 * indexing, privacy filtering, grouping and deletion — not semantic quality.
 */
const DIMS = 64;
const STOP = new Set(['the', 'a', 'to', 'i', 'my', 'and', 'of', 'for', 'is', 'an', 'in', 'on']);
function fakeEmbed(text: string): number[] {
  const v = new Array<number>(DIMS).fill(0);
  for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    if (STOP.has(word) || word === 'search' || word === 'query' || word === 'document') continue;
    let h = 0;
    for (const ch of word) h = (h * 31 + ch.charCodeAt(0)) % DIMS;
    v[h] += 1;
  }
  return v;
}
const embeddings = {
  calls: 0,
  embed(texts: string[]): Promise<number[][]> {
    this.calls++;
    return Promise.resolve(texts.map(fakeEmbed));
  },
};

const NOW = '2026-10-27T12:00:00.000Z';

describe('Long-term recall (integration, real PostgreSQL)', () => {
  let t: TestApp;
  let clock: FixedClock;
  let recall: RecallService;
  let ollama: ScriptedProvider;
  let client: BrowserClient;
  let userId: string;

  beforeAll(async () => {
    clock = new FixedClock(new Date(NOW));
    ollama = new ScriptedProvider('ollama', 'local', ['llama3.2']);
    ollama.toolModels.add('llama3.2');
    const anthropic = new ScriptedProvider('anthropic', 'cloud', ['claude-opus-5-5']);
    anthropic.toolModels.add('claude-opus-5-5');
    t = await createTestApp({ clock, embeddings, providers: { ollama, anthropic } });
    recall = t.app.get(RecallService);
  });

  beforeEach(async () => {
    await t.reset();
    clock.set(NOW);
    const registered = await registerUser(t.app);
    client = registered.client;
    userId = registered.user.id;
  });

  afterAll(() => t.close());

  const conversation = async (privacyMode: 'local_only' | 'cloud_allowed') => {
    const res = await client.post('/api/conversations', {
      privacyMode,
      provider: privacyMode === 'local_only' ? 'ollama' : 'anthropic',
      model: privacyMode === 'local_only' ? 'llama3.2' : 'claude-opus-5-5',
    });
    return conversationSummarySchema.parse(res.body.conversation);
  };
  const say = (conversationId: string, content: string, role: 'user' | 'assistant' = 'user') =>
    t.prisma.message.create({
      // Dated on the test clock (not the database's real time), so "quiet for a while" is stable.
      data: { conversationId, userId, role, content, status: 'complete', createdAt: new Date(NOW) },
    });

  it('indexes what the user said and finds it by topic; local-only stays out of cloud chats', async () => {
    const local = await conversation('local_only');
    const cloud = await conversation('cloud_allowed');
    await say(local.id, 'My idea: a garden planner app that tracks watering schedules');
    await say(cloud.id, 'I want to plan a trip to Lisbon in spring');
    await say(cloud.id, 'ok'); // too short to recall
    expect(await recall.indexPending()).toBe(2);
    expect(await recall.indexPending()).toBe(0); // nothing new

    const localHits = await recall.search(userId, 'garden watering planner', { cloud: false });
    expect(localHits?.[0]).toMatchObject({ kind: 'message', conversationId: local.id });
    expect(await recall.search(userId, 'garden watering planner', { cloud: true })).toEqual([]);
    const tripHits = await recall.search(userId, 'Lisbon trip spring', { cloud: true });
    expect(tripHits?.[0]?.text).toContain('Lisbon');

    // The model's tool: a cloud conversation never receives local-only content.
    const actions = t.app.get(ActionsService);
    const fromCloud = await actions.invoke(
      { userId, actor: 'model', conversationId: cloud.id },
      'search_history',
      { query: 'garden watering planner' },
    );
    expect(fromCloud.kind === 'read' && fromCloud.output['total']).toBe(0);
    const fromLocal = await actions.invoke(
      { userId, actor: 'model', conversationId: local.id },
      'search_history',
      { query: 'garden watering planner' },
    );
    expect(JSON.stringify(fromLocal)).toContain('garden planner');
  });

  it('memories are recallable while approved, gone the moment they change or are deleted', async () => {
    const created = await client.post('/api/memories', {
      content: 'Works at Acme Robotics as a staff engineer',
      category: 'fact',
      scope: 'any',
    });
    expect(created.status).toBe(201);
    await recall.indexPending();
    expect(await t.prisma.recallItem.count({ where: { kind: 'memory' } })).toBe(1);
    const scores = await recall.memoryScores(userId, 'Acme Robotics staff engineer');
    expect([...(scores?.values() ?? [])][0]).toBeGreaterThan(0.5);

    await client.delete(`/api/memories/${created.body.memory.id}`);
    expect(await t.prisma.recallItem.count({ where: { kind: 'memory' } })).toBe(0);
  });

  it('groups similar ideas together', async () => {
    for (const content of [
      'A garden planner app that tracks watering',
      'Garden planner app that tracks watering reminders',
      'Learn to play the cello this winter',
    ]) {
      await client.post('/api/memories', { content, category: 'idea', scope: 'any' });
    }
    await recall.indexPending();
    const res = await client.get('/api/memories/ideas');
    expect(res.body.semantic).toBe(true);
    expect(
      (res.body.groups as { memories: { content: string }[] }[]).map((g) => g.memories.length),
    ).toEqual([2, 1]);
  });

  it('summarises a quiet conversation with the local model only', async () => {
    const cloud = await conversation('cloud_allowed');
    for (const [role, text] of [
      ['user', 'I am planning the Q4 offsite for my team'],
      ['assistant', 'Great, where would you like to go?'],
      ['user', 'Somewhere near the mountains, for 20 people'],
      ['assistant', 'Noted: mountains, 20 people.'],
    ] as const) {
      await say(cloud.id, text, role);
    }
    clock.set('2026-10-27T12:30:00.000Z');
    ollama.script = {
      kind: 'reply',
      chunks: ['The user is planning a Q4 team offsite near the mountains for 20 people.'],
    };
    const before = ollama.calls.length;
    expect(await recall.summarizeIdle()).toBe(1);
    expect(ollama.calls.length).toBe(before + 1);
    const summary = await t.prisma.recallItem.findFirstOrThrow({ where: { kind: 'summary' } });
    expect(summary.text).toContain('Q4 team offsite');
    expect(summary.localOnly).toBe(false);
    expect(await recall.summarizeIdle()).toBe(0); // up to date
  });
});
