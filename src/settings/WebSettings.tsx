import { useEffect, useState } from 'react';
import { Archive, Braces, HardDrive, RefreshCw, Store } from 'lucide-react';
import type { PageScriptLibrary, Workspace } from '../types';
import { providerNames } from '../agent-backends';

// 正式的网页草稿服务不使用桌面预览中的 MCP、比特浏览器或演示密钥。
export function WebSettings({
  data,
  onAgent,
  onShops,
  onRecords,
  agentOpen,
}: {
  data: Workspace;
  agentOpen: boolean;
  onAgent: () => void;
  onShops: () => void;
  onRecords: () => void;
}) {
  const [scripts, setScripts] = useState<PageScriptLibrary>();
  const [error, setError] = useState('');
  const [revision, reload] = useState(0);
  useEffect(() => {
    if (agentOpen) return;
    let alive = true;
    setError('');
    setScripts(undefined);
    window.desktop.pageScripts().then(
      (next) => {
        if (alive) setScripts(next);
      },
      (e) => {
        if (alive) setError((e as Error).message);
      },
    );
    return () => {
      alive = false;
    };
  }, [revision, agentOpen]);
  const active = data.tasks.filter((task) => !task.clearedAt);
  const saved = active.filter((t) => t.status === 'succeeded' && t.webDraftOnly).length;
  const auto = scripts?.draftLearning;
  return (
    <section className="settings" aria-label="网页设置">
      <div className="page-heading">
        <div>
          <h1>设置</h1>
          <p>管理本机网页的店铺连接、草稿和扩展脚本</p>
        </div>
        <button
          type="button"
          className="button"
          disabled={!scripts && !error}
          onClick={() => reload((r) => r + 1)}
        >
          <RefreshCw size={15} />
          刷新脚本状态
        </button>
      </div>
      <div className="settings-sections">
        <div className="settings-section">
          <h2 className="settings-section-title">商品与草稿</h2>
          <article className="settings-card settings-group-card">
            <div className="settings-row">
              <span className="settings-icon" aria-hidden>
                <Archive size={18} />
              </span>
              <div className="settings-copy">
                <div className="settings-title-line">
                  <h3>保存方式</h3>
                  <span className="settings-badge ok">
                    {data.webDraftOnly !== false ? '仅存草稿' : '默认存草稿'}
                  </span>
                </div>
                <p>
                  {data.webDraftOnly !== false
                    ? '不会自动发布、入仓或放入待售。'
                    : '淘宝入仓或京东待售需要单独选择。'}
                  草稿回执保留在本机。
                </p>
              </div>
              <button className="button" onClick={onRecords}>
                查看执行记录
              </button>
            </div>
            <div className="settings-row">
              <span className="settings-icon" aria-hidden>
                <Store size={18} />
              </span>
              <div className="settings-copy">
                <h3>店铺会话与千牛草稿箱</h3>
                <p>
                  {data.autoMakeRoom
                    ? '自动腾位已开启。千牛同类目满额且核对通过后，先备份再移除一条旧草稿。'
                    : '自动腾位未开启，千牛同类目满额时暂停该商品。'}
                </p>
              </div>
              <button className="button" onClick={onShops}>
                管理店铺
              </button>
            </div>
            <div className="settings-row">
              <span className="settings-icon" aria-hidden>
                <HardDrive size={18} />
              </span>
              <div className="settings-copy">
                <h3>本机资料库</h3>
                <p>
                  共 {data.products.length} 件商品，{active.length} 条未归档任务，其中已保存 {saved}{' '}
                  件草稿。计数来自本机执行记录。
                </p>
              </div>
            </div>
          </article>
        </div>
        <div className="settings-section">
          <h2 className="settings-section-title">自动化</h2>
          <article className="settings-card settings-group-card">
            <div className="settings-row">
              <span className="settings-icon" aria-hidden>
                <Braces size={18} />
              </span>
              <div className="settings-copy">
                <div className="settings-title-line">
                  <h3>网页扩展脚本</h3>
                  {scripts?.webBackend && (
                    <span className="settings-badge info">
                      {providerNames[scripts.webBackend.provider]}
                    </span>
                  )}
                </div>
                {scripts ? (
                  <>
                    <p>
                      脚本复用 {scripts.stats.reused} 次 · 已学习 {scripts.stats.learned} 次 ·
                      模型调用 {scripts.stats.modelCalls} 次
                    </p>
                    <p>
                      页面定位{scripts.locate ? '已开' : '已关'} · 异常恢复
                      {scripts.recovery ? '已开' : '已关'}
                      {auto && ' · 类目匹配辅助' + (auto.categoryMatch ? '已开' : '已关')}
                    </p>
                  </>
                ) : error ? (
                  <p role="alert">{error}</p>
                ) : (
                  <p role="status">正在读取本机脚本…</p>
                )}
              </div>
              <button type="button" className="button" onClick={onAgent}>
                模型与脚本库
              </button>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
