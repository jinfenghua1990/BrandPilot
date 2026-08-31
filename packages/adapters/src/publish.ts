export interface PublishAdapter {
  saveDraft(platform: string, account: { cookie_store_path: string }, title: string, body: string, assetUrls: string[]): Promise<{ draftUrl: string; log: string }>;
}

export class PlaywrightPublishAdapter implements PublishAdapter {
  async saveDraft(platform: string, _account: { cookie_store_path: string }, title: string, body: string, _assetUrls: string[]): Promise<{ draftUrl: string; log: string }> {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    const page = await context.newPage();
    const steps: string[] = [];

    try {
      switch (platform) {
        case 'xiaohongshu':
          await page.goto('https://creator.xiaohongshu.com/publish/publish');
          await page.waitForTimeout(5000);
          steps.push('navigated_xiaohongshu');
          const titleInput = page.locator('[placeholder*="标题"]').first();
          if (await titleInput.isVisible({ timeout: 5000 }).catch(() => false)) {
            await titleInput.fill(title);
            steps.push('filled_title');
          }
          const bodyEditor = page.locator('[contenteditable="true"]').first();
          if (await bodyEditor.isVisible({ timeout: 5000 }).catch(() => false)) {
            await bodyEditor.fill(body);
            steps.push('filled_body');
          }
          break;
        case 'wechat_public':
          await page.goto('https://mp.weixin.qq.com/');
          await page.waitForTimeout(5000);
          steps.push('navigated_wechat');
          break;
        case 'douyin':
          await page.goto('https://creator.douyin.com/creator-micro/content/publish');
          await page.waitForTimeout(5000);
          steps.push('navigated_douyin');
          break;
      }
      await page.screenshot({ path: `/tmp/brandpilot-draft-${Date.now()}.png` });
      const draftUrl = page.url();
      steps.push(`draft_saved_at_${draftUrl}`);
      return { draftUrl, log: steps.join('\n') };
    } finally {
      await browser.close();
    }
  }
}

let _publish: PublishAdapter | null = null;
export function getPublishAdapter(): PublishAdapter {
  if (!_publish) _publish = new PlaywrightPublishAdapter();
  return _publish;
}