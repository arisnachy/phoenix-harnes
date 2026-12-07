import type { Page } from 'playwright'

/**
 * Expose the session tabs through the same compact-header action available to the user.
 * @param page - Browser page with a selected conversation.
 * @param timeout - Maximum wait in milliseconds for each user-facing control.
 */
export async function revealConversationTabs(page: Page, timeout: number): Promise<void> {
  const chat = page.getByRole('tab', { name: 'Chat', exact: true })
  const expand = page.getByRole('button', { name: 'Expandir barra superior', exact: true })
  await chat.or(expand).first().waitFor({ timeout })
  if (!(await chat.isVisible())) await expand.click({ timeout })
  await chat.waitFor({ timeout })
}
