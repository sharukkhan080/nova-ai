import { expect, type Page, test } from '@playwright/test';
import {
  clearFakeRequests,
  FAKE_ANTHROPIC_URL,
  FAKE_OLLAMA_URL,
  fakeRequests,
  openConversationOptions,
  register,
  uniqueEmail,
} from './helpers.js';

// Tool calling end to end: the real Angular app and API, with the fake Ollama /
// Anthropic servers acting as models (see apps/api/test/fakes). A user message
// containing `[call NAME {json}]` makes the fake model call that tool.

async function sendMessage(page: Page, text: string) {
  await page.getByTestId('composer-input').fill(text);
  await page.getByTestId('composer-input').press('Enter');
}

const lastReply = (page: Page) => page.getByTestId('message').last();

type Recorded = { path: string; body: unknown };
const chatBodies = async (url: string, path: string) =>
  ((await fakeRequests(url)) as Recorded[])
    .filter((r) => r.path === path)
    .map((r) => r.body as { tools?: unknown[]; tool_choice?: unknown });

test.beforeEach(async ({ page }) => {
  await clearFakeRequests();
  await register(page, uniqueEmail('tools'), 'Tool User');
});

test('a proposed change waits for approval, then applies once; Activity shows it', async ({
  page,
}) => {
  await sendMessage(
    page,
    'Add it please [call create_task {"title":"Buy oat milk","priority":"high"}]',
  );

  const card = page.getByTestId('approval-card');
  await expect(card).toBeVisible();
  await expect(card.getByTestId('approval-risk')).toHaveText('Change');
  await expect(card.getByTestId('approval-summary')).toContainText('New task “Buy oat milk”');
  await expect(card.getByTestId('approval-summary')).toContainText('Priority: high');
  await expect(card.getByTestId('approval-countdown')).toHaveText(/^(10:00|9:\d\d)$/);
  // The model's reply was told the change is only proposed.
  await expect(lastReply(page).getByTestId('message-content')).toContainText('Proposed only');
  // Local-only: nothing went to the cloud.
  expect(await fakeRequests(FAKE_ANTHROPIC_URL)).toHaveLength(0);
  const ollamaChats = await chatBodies(FAKE_OLLAMA_URL, '/api/chat');
  expect(ollamaChats[0]?.tools?.length).toBeGreaterThan(0);

  // Nothing exists until approved.
  await page.getByTestId('nav-planning').click();
  await page.getByTestId('planning-tasks').click();
  await expect(page.getByTestId('task-row')).toHaveCount(0);
  await page.goBack();
  await page.goBack();

  await page.getByTestId('approval-card').getByTestId('approve').click();
  await expect(page.getByTestId('approval-card').getByTestId('approval-status')).toHaveText('Done');
  await expect(page.getByTestId('approval-card').getByTestId('approve')).toHaveCount(0);

  // Survives a reload with its final state.
  await page.reload();
  await expect(page.getByTestId('approval-card').getByTestId('approval-status')).toHaveText('Done');

  await page.getByTestId('nav-planning').click();
  await page.getByTestId('planning-tasks').click();
  await expect(page.getByTestId('task-row')).toHaveCount(1);
  await expect(page.getByTestId('task-row')).toContainText('Buy oat milk');

  await page.getByTestId('nav-activity').click();
  const row = page.getByTestId('activity-row').filter({ hasText: 'Create a task' });
  await expect(row.getByTestId('activity-status')).toHaveText('Done');
  await row.getByTestId('activity-details').click();
  await expect(row.getByTestId('activity-events')).toContainText('Requested by the model');
  await expect(row.getByTestId('activity-events')).toContainText('Approved by you');
  await expect(page.getByTestId('approve')).toHaveCount(0);
});

test('rejecting a proposal changes nothing; lookups show which tools were used', async ({
  page,
}) => {
  await page.getByTestId('nav-planning').click();
  await page.getByTestId('planning-tasks').click();
  await page.getByTestId('task-title').fill('Water the plants');
  await page.getByTestId('task-add').click();
  await expect(page.getByTestId('task-row')).toHaveCount(1);
  await page.getByTestId('nav-chat').click();

  await sendMessage(page, 'What is on my list? [call list_tasks {"view":"open"}]');
  await expect(lastReply(page).getByTestId('tool-activity')).toContainText('Looked at your tasks');
  await expect(lastReply(page).getByTestId('message-content')).toContainText('Water the plants');

  await sendMessage(page, 'Also add one [call create_task {"title":"Never mind"}]');
  await expect(page.getByTestId('approval-card')).toBeVisible();
  await page.getByTestId('approval-card').getByTestId('reject').click();
  await expect(page.getByTestId('approval-card').getByTestId('approval-status')).toHaveText(
    'Rejected',
  );
  await expect(page.getByTestId('approval-card').getByTestId('approval-outcome')).toContainText(
    'Nothing was changed',
  );

  await page.getByTestId('nav-planning').click();
  await page.getByTestId('planning-tasks').click();
  await expect(page.getByTestId('task-row')).toHaveCount(1);
});

test('a model without tool support is never sent tools', async ({ page }) => {
  await page.getByTestId('model-select').selectOption({ label: 'qwen2.5:fake' });
  await sendMessage(page, 'hello [call list_tasks {}]');

  await expect(lastReply(page).getByTestId('message-content')).toHaveText(
    'Echo: hello [call list_tasks {}]',
  );
  await openConversationOptions(page);
  await expect(page.getByTestId('tools-unsupported')).toBeVisible();
  await expect(page.getByTestId('tools-enabled')).not.toBeChecked();
  await expect(page.getByTestId('tools-enabled')).toBeDisabled();
  const bodies = await chatBodies(FAKE_OLLAMA_URL, '/api/chat');
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).not.toHaveProperty('tools');
});

test('cloud conversations start without tools and need explicit consent', async ({ page }) => {
  await page.getByTestId('privacy-cloud').check();
  await page.getByTestId('model-select').selectOption({ label: 'Claude Opus 5.5' });
  await sendMessage(page, 'first [call list_tasks {}]');
  await expect(lastReply(page).getByTestId('message-content')).toHaveText(
    'Echo: first [call list_tasks {}]',
  );
  await openConversationOptions(page);
  await expect(page.getByTestId('tools-enabled')).not.toBeChecked();
  let bodies = await chatBodies(FAKE_ANTHROPIC_URL, '/v1/messages');
  expect(bodies[0]).not.toHaveProperty('tools');

  // Turning tools on asks first; cancelling keeps them off.
  await page.getByTestId('tools-enabled').click();
  await expect(page.getByTestId('cloud-tools-confirm')).toContainText('Anthropic, a cloud service');
  await page.getByTestId('cloud-tools-cancel').click();
  await expect(page.getByTestId('tools-enabled')).not.toBeChecked();

  await page.getByTestId('tools-enabled').click();
  await page.getByTestId('cloud-tools-accept').click();
  await expect(page.getByTestId('tools-enabled')).toBeChecked();

  await sendMessage(page, 'second [call list_tasks {}]');
  await expect(lastReply(page).getByTestId('tool-activity')).toContainText('Looked at your tasks');
  bodies = await chatBodies(FAKE_ANTHROPIC_URL, '/v1/messages');
  expect(bodies.at(-2)?.tools?.length).toBeGreaterThan(0);
  // Local-only data never moved: the cloud conversation used only Anthropic.
  expect(await chatBodies(FAKE_OLLAMA_URL, '/api/chat')).toHaveLength(0);
});
