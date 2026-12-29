import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import type { OrderShopDirectory, PlatformId } from '../src/types';

// 只接受采集库的明确渠道名。不能用 normalizePlatform，它会把未知值当成拼多多。
const channels = new Map<string, PlatformId>([
  ['京东', 'jd'],
  ['京麦', 'jd'],
  ['jd', 'jd'],
  ['千牛', 'taobao'],
  ['淘宝', 'taobao'],
  ['天猫', 'taobao'],
  ['抖店', 'douyin'],
  ['抖音', 'douyin'],
  ['拼多多', 'pdd'],
]);

function hasPendingWrites(file: string) {
  return ['-wal', '-journal'].some(
    (suffix) => statSync(file + suffix, { throwIfNoEntry: false })?.size,
  );
}

function defaultDatabase() {
  if (process.env.SHOP_ORDER_COLLECT_DB) return process.env.SHOP_ORDER_COLLECT_DB;
  if (process.platform === 'win32') return 'E:/workspace/shop-order-collect/jm_collect.db';
  if (process.platform !== 'darwin') return '';
  return (
    [
      'Documents/code/order-collect',
      'Documents/code/shop-order-collect',
      'workspace/shop-order-collect',
      'Documents/京麦采集',
    ]
      .map((folder) => path.join(homedir(), folder, 'jm_collect.db'))
      .find((file) => statSync(file, { throwIfNoEntry: false })?.isFile()) ?? ''
  );
}

/** 每次打开选店重新读取。路径仅由本机进程配置，网页和 IPC 不能传入路径。 */
export function readOrderShops(file?: string): OrderShopDirectory {
  try {
    file ??= defaultDatabase();
    const before = file && statSync(file, { throwIfNoEntry: false });
    if (!before || !before.isFile()) return { status: 'missing', shops: [] };
    // immutable 避免创建 WAL/SHM 或恢复日志。遇到未合并的写入不读取旧快照。
    if (hasPendingWrites(file)) return { status: 'busy', shops: [] };
    const url = pathToFileURL(file);
    url.search = 'mode=ro&immutable=1';
    const db = new DatabaseSync(url.href, { readOnly: true });
    try {
      db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
      const rows = db
        .prepare(
          `
        SELECT platform, shop_name FROM stores WHERE enabled = 1 ORDER BY platform, shop_name
      `,
        )
        .all();
      const after = statSync(file);
      if (before.mtimeMs !== after.mtimeMs || before.ino !== after.ino || hasPendingWrites(file))
        return { status: 'busy', shops: [] };
      const shops = rows.flatMap(({ platform, shop_name }) => {
        const channel = typeof platform === 'string' ? platform.trim() : '';
        const name = typeof shop_name === 'string' ? shop_name.trim() : '';
        if (!channel || !name) return [];
        const id =
          'order:' +
          createHash('sha256')
            .update(JSON.stringify([platform, shop_name]))
            .digest('hex');
        return [{ id, channel, name, platform: channels.get(channel) ?? null }];
      });
      return { status: 'ready', shops };
    } finally {
      db.close();
    }
  } catch {
    return { status: 'unavailable', shops: [] };
  }
}
