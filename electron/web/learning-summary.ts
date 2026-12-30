import path from 'node:path';
import type { Shop, AgentConfigInput, DraftLearningSummary } from '../../src/types';
import { CategoryRecipeStore } from '../category-attribute-agent';
import { DRAFT_MODEL_WAIT_MS } from '../draft-assistance';

// 扩展页只显示本店规则状态和数量，不传模型配置、商品值、店铺标识和文件路径。
export function readLearningSummary(
  entries: Shop[],
  directory: string,
  config?: AgentConfigInput,
): DraftLearningSummary {
  const shops = entries.flatMap((shop) => {
    if (
      !shop.platform ||
      !/^(?:order|localpdd):[0-9a-f]{64}$/.test(shop.id) ||
      (shop.browserProfile?.provider !== 'order-collector' &&
        shop.browserProfile?.provider !== 'pdd-local') ||
      shop.browserProfile.profileId !== shop.id
    )
      return [];
    const cache = new CategoryRecipeStore(
      path.join(
        directory,
        'draft-learning',
        shop.id.replace(/^order:/, '').replace(/^localpdd:/, 'pdd-'),
      ),
    );
    const rules = cache.list().filter((v) => v.platform === shop.platform);
    if (!rules.length) return [];
    const count = (status: (typeof rules)[number]['status']) =>
      rules.filter((v) => v.status === status).length;
    return [
      {
        name: shop.name,
        platform: shop.platform,
        active: count('active'),
        verified: count('verified'),
        candidate: count('candidate'),
      },
    ];
  });
  return {
    shops,
    waitLimitMs: DRAFT_MODEL_WAIT_MS,
    categoryMatch: !!config?.autoLocate && !config?.pageScriptsOnly,
    categoryMapping: !!config?.autoAdaptNewCategory && !config?.pageScriptsOnly,
  };
}
