import { normalizePlatform } from './platforms';
import type { OrderShop, PlatformId, Shop } from './types';

export type SupportedOrderShop = OrderShop & { platform: PlatformId };

export function shopPickerOptions(
  local: Shop[],
  directory: OrderShop[],
  target: PlatformId | undefined,
  preview: boolean,
) {
  const saved = target ? local.filter((s) => normalizePlatform(s.platform) === target) : local;
  const pending: SupportedOrderShop[] = [];
  const other: OrderShop[] = [];
  for (const entry of directory) {
    if (!entry.platform || (target && entry.platform !== target)) {
      other.push(entry);
    } else if (
      !saved.some(
        (s) => normalizePlatform(s.platform) === entry.platform && s.name.trim() === entry.name,
      )
    ) {
      pending.push({ ...entry, platform: entry.platform });
    }
  }
  // 桌面版只能向本机配置的店铺建任务。网页替身仅在当前选店和模拟任务中使用。
  if (!preview || !pending.length) return { shops: saved, pending, other };
  const simulations: Shop[] = pending.map(({ id, name, platform }) => ({
    id,
    name,
    platform,
    account: '',
    credentialsSaved: false,
    updatedAt: '',
  }));
  return {
    shops: [...saved.filter((s) => !s.id.startsWith('preview-')), ...simulations],
    pending: [],
    other,
  };
}
