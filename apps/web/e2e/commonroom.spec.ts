import { expect, test } from '@playwright/test';

test('sign-in, post creation, comment, vote, and seeded DM flow', async ({
  page,
}) => {
  // 1. Sign in as seeded alice@commonroom.test
  await page.goto('/login');
  await page.getByLabel('Email').fill('alice@commonroom.test');
  await page.getByLabel('Password').fill('password123');
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page.getByText('Your Workspaces')).toBeVisible();
  const storedToken = await page.evaluate(() =>
    window.localStorage.getItem('commonroom.accessToken'),
  );
  expect(storedToken).toBeNull();

  await page.getByRole('link', { name: 'Open Feed' }).first().click();
  await expect(page.getByRole('button', { name: 'New Post' })).toBeVisible();

  // Reload to verify access token is restored via HttpOnly refresh cookie
  await page.reload();
  await expect(page.getByRole('button', { name: 'New Post' })).toBeVisible();

  // 2. Create a post
  await page.getByRole('button', { name: 'New Post' }).click();
  const postTitle = `Playwright Post ${Date.now()}`;
  await page.getByLabel('Title').fill(postTitle);
  await page.getByLabel('Content (Markdown)').fill('Hello **Playwright**!');
  await page.getByRole('button', { name: 'Publish Post' }).click();

  await expect(page.getByRole('link', { name: postTitle })).toBeVisible();
  await page.getByRole('link', { name: postTitle }).click();

  // 3. Upvote the post and add a comment
  await page.getByRole('button', { name: 'Upvote post' }).click();
  await expect(page.getByText('Score: 1')).toBeVisible();

  await page.getByLabel('Comment text').fill('Playwright comment reply');
  await page.getByRole('button', { name: 'Post Comment' }).click();
  await expect(page.getByText('Playwright comment reply')).toBeVisible();

  // 4. Open Chat and verify seeded DM conversation + send DM
  await page.getByRole('link', { name: 'Chat' }).click();
  await expect(page.getByText('Seeded DM hello from Bob')).toBeVisible();

  const dmText = `Playwright DM ${Date.now()}`;
  await page.getByLabel('Message').fill(dmText);
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText(dmText)).toBeVisible();
});
