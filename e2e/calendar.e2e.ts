import { expect, test } from '@playwright/test';
import { clearFakeRequests, FAKE_OLLAMA_URL, register, uniqueEmail } from './helpers.js';

// Calendar subscription → the home screen and greeting know the day; the model
// can read the calendar; and "remember" saves a memory only after approval.

test.beforeEach(async () => {
  await clearFakeRequests();
});

test('a subscribed calendar shows up on the home screen, in the greeting and to the model', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await register(page, uniqueEmail('calendar'), 'Cal');
  await expect(page.getByTestId('brief-calendar')).toContainText('Connect your calendar');

  // Settings → Calendar: the secret address is sent once and never shown again.
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('calendar-empty')).toBeVisible();
  await page.getByTestId('calendar-label').fill('Work');
  await page.getByTestId('calendar-url').fill(`${FAKE_OLLAMA_URL}/calendar/secret.ics`);
  await page.getByTestId('calendar-add').click();
  const source = page.getByTestId('calendar-source');
  await expect(source).toContainText('Work');
  await expect(source).toContainText('2 events');
  await expect(page.getByTestId('calendar-settings')).not.toContainText('secret.ics');

  // Home: today's event in the brief and in EVA's greeting.
  await page.getByTestId('nav-chat').click();
  await expect(page.getByTestId('brief-calendar')).toContainText('1 event today');
  await expect(page.getByTestId('brief-calendar')).toContainText('Design review');
  await expect(page.getByTestId('welcome-day')).toContainText('Today you have 1 event');
  await expect(page.getByTestId('welcome-day')).toContainText('Design review');

  // The model can look at the calendar (a lookup runs at once).
  await page
    .getByTestId('composer-input')
    .fill('What is on my calendar? [call get_calendar_events {}]');
  await page.getByTestId('composer-input').press('Enter');
  await expect(page.getByTestId('tool-activity')).toContainText('Looked at your calendar');
});

test('EVA can propose remembering something; it is saved only after approval', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await register(page, uniqueEmail('remember'), 'Remember');
  await page
    .getByTestId('composer-input')
    .fill(
      'I prefer morning meetings [call remember {"content":"Prefers morning meetings","category":"preference"}]',
    );
  await page.getByTestId('composer-input').press('Enter');
  const card = page.getByTestId('approval-card');
  await expect(card).toContainText('Remember “Prefers morning meetings”');
  await expect(card).toContainText('local models only');

  // Not saved yet.
  await page.getByTestId('nav-memory').click();
  await expect(page.getByText('Prefers morning meetings')).toHaveCount(0);
  await page.getByTestId('nav-chat').click();
  await page.getByTestId('toggle-conversations').click();
  await page.getByTestId('conversation-link').first().click();

  await page.getByRole('complementary', { name: 'Assistant' }).getByTestId('approve').click();
  await expect(card).toContainText('Done');
  await page.getByTestId('nav-memory').click();
  await expect(page.getByText('Prefers morning meetings')).toBeVisible();
});

test('with Autonomy on, a task EVA hears about is created at once and can be undone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await register(page, uniqueEmail('auto'), 'Auto', { autonomy: true });
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('auto-plans')).toBeChecked();
  await expect(page.getByTestId('auto-memories')).toBeChecked();
  // Overview: the assistant with the cards, so the planning card shows the new task.
  await page.getByTestId('nav-overview').click();

  await page
    .getByTestId('composer-input')
    .fill('I need to book flights [call create_task {"title":"Book flights"}]');
  await page.getByTestId('composer-input').press('Enter');
  const card = page.getByTestId('approval-card');
  await expect(card.getByTestId('approval-auto')).toContainText('Done automatically');
  await expect(card.getByTestId('approve')).toHaveCount(0);
  await expect(page.getByTestId('planning-due')).toBeVisible();

  await card.getByTestId('undo').click();
  await expect(card.getByTestId('approval-status')).toHaveText('Undone');
  await page.getByTestId('nav-planning').click();
  await page.getByRole('button', { name: 'Tasks' }).click();
  await expect(page.getByText('Book flights')).toHaveCount(0);
});

test('EVA can open a website in a new tab', async ({ page, context }) => {
  await context.route('https://example.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Example</title>' }),
  );
  await register(page, uniqueEmail('open'), 'Opener');
  const popup = context.waitForEvent('page');
  await page
    .getByTestId('composer-input')
    .fill('Open it [call open_website {"url":"example.com"}]');
  await page.getByTestId('composer-input').press('Enter');
  const tab = await popup;
  await expect(tab).toHaveURL('https://example.com/');
  await expect(page.getByTestId('tool-activity')).toContainText('Opened a website');
});
