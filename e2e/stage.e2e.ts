import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { register, setVoiceSettings, uniqueEmail } from './helpers.js';

// The big screen: while EVA answers it takes the screen with what you said and
// the reply as captions, stays a moment, and gives the screen back on Esc.

test('a reply takes the big screen, then Esc returns to the chat', async ({ page }) => {
  await register(page, uniqueEmail('stage'), 'Stage', { stage: true });

  await page.getByTestId('composer-input').fill('hello stage');
  await page.getByTestId('composer-input').press('Enter');

  const stage = page.getByRole('dialog', { name: /EVA/ });
  await expect(stage).toBeVisible();
  await expect(page.getByTestId('stage-heard')).toContainText('hello stage');
  await expect(page.getByTestId('stage-caption')).toContainText('Echo: hello stage');
  // The reply is also in the conversation, as always.
  await expect(page.getByTestId('message').last()).toContainText('Echo: hello stage');
  await expect(page.getByTestId('stage-close')).toBeFocused();

  const axe = await new AxeBuilder({ page }).include('[data-testid="stage"]').analyze();
  expect(axe.violations).toEqual([]);

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('stage')).toHaveCount(0);
  await expect(page.getByTestId('composer-input')).toBeFocused();

  // The next message brings it back; turned off in Settings, it never shows.
  // Only the new turn is shown, never the previous one.
  await page.getByTestId('composer-input').fill('again');
  await page.getByTestId('composer-input').press('Enter');
  await expect(page.getByTestId('stage')).toBeVisible();
  await expect(page.getByTestId('stage-caption')).toContainText('Echo: again');
  await expect(page.getByTestId('stage-heard')).toContainText('again');
  await expect(page.getByTestId('stage')).not.toContainText('hello stage');
  await page.getByTestId('stage-close').click();

  await setVoiceSettings(page, { stage: false });
  await page.getByTestId('composer-input').fill('no stage please');
  await page.getByTestId('composer-input').press('Enter');
  await expect(page.getByTestId('message').last()).toContainText('Echo: no stage please');
  await expect(page.getByTestId('stage')).toHaveCount(0);
});
