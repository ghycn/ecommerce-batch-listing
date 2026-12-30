import { webDrafts } from '../dev-mode';
import { useEffect, useState } from 'react';
import { webRequest } from '../web/requests';
import type { OrderShopDirectory, OrderShop } from '../types';

export function UnlockOrderShops({ refresh }: { refresh: () => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function unlock() {
    setPending(true);
    setError('');
    try {
      await webRequest('unlock-order-shops');
      refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  return (
    <div>
      <button className="button" type="button" disabled={pending} onClick={() => void unlock()}>
        {pending ? '请完成系统验证…' : '解锁指标看板连接'}
      </button>
      {error && <div role="alert">{error}</div>}
    </div>
  );
}

export function WebShopDirectory({
  sessions = false,
  autoMakeRoom,
  busy,
  onWorkspace,
}: {
  sessions?: boolean;
  autoMakeRoom?: boolean;
  busy?: boolean;
  onWorkspace?: (data: import('../types').Workspace) => void;
} = {}) {
  const [changing, setChanging] = useState<boolean>();
  const [directory, setDirectory] = useState<OrderShopDirectory>();
  const [reload, setReload] = useState(0);
  const [checking, setChecking] = useState('');
  const [addingPdd, setAddingPdd] = useState(false);
  const [pddName, setPddName] = useState('');
  const [verified, setVerified] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    window.desktop.listOrderShops().then(
      (result) => {
        if (active) setDirectory(result);
      },
      () => {
        if (active) setDirectory({ status: 'unavailable', shops: [] });
      },
    );
    return () => {
      active = false;
    };
  }, [reload]);

  async function check(shop: OrderShop) {
    setChecking(shop.id);
    setError('');
    setVerified((prev) => ({ ...prev, [shop.id]: '' }));
    try {
      const result = await webRequest<{ verified: boolean }>('check-order-session', shop.id);
      if (!result.verified) throw Error('核对未通过');
      const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      setVerified((prev) => ({ ...prev, [shop.id]: time }));
    } catch (e) {
      setError(shop.name + ' · ' + (e as Error).message);
    } finally {
      setChecking('');
    }
  }

  const pending = directory?.pendingPdd;
  const connectPdd = async (step: 'open' | 'confirm' | 'cancel', name?: string) => {
    if (checking || busy) return;
    setError('');
    setChecking('pdd-login');
    try {
      if (step === 'open') {
        const started = await webRequest<NonNullable<OrderShopDirectory['pendingPdd']>>(
          'pdd-login-open',
          name || pending?.name || pddName.trim(),
        );
        setDirectory((prev) => (prev ? { ...prev, pendingPdd: started } : prev));
      } else if (pending) {
        await webRequest('pdd-login-' + step, pending.id);
        if (step === 'confirm')
          setVerified((prev) => ({
            ...prev,
            [pending.id]: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
          }));
        setAddingPdd(false);
        setPddName('');
        setDirectory(await window.desktop.listOrderShops());
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChecking('');
    }
  };
  const shops = directory?.shops ?? [];
  const locals = shops.filter((s) => s.id.startsWith('localpdd:')).length;
  const pddAvailable = webDrafts && directory?.canBindLocalPdd;
  const disabled = !!busy || !!checking || changing !== undefined;
  const saved = shops.filter((s) => s.session === 'saved').length;
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>{sessions ? '浏览器管理' : '店铺管理'}</h1>
          <p>
            {sessions
              ? '网页复用每家店铺的独立会话。已保存的会话需在发品前核对登录，核对时会打开对应商家后台。'
              : directory?.canCheckSession && saved
                ? webDrafts
                  ? '核对登录只读取身份信息。发品时按所选店铺分别核验，默认保存草稿。'
                  : '核对登录会打开所选店铺的商家后台，只读取身份信息。上架仍为模拟。'
                : pddAvailable
                  ? '可以复用指标看板已登记的店铺，也可单独连接拼多多商家后台。'
                  : '店铺来自本机指标看板。请在看板管理登录，再返回刷新店铺。'}
          </p>
        </div>
        <div className="button-group">
          {pddAvailable && !addingPdd && !pending && (
            <button
              type="button"
              className="button primary"
              disabled={disabled}
              onClick={() => {
                setAddingPdd(true);
                setError('');
              }}
            >
              连接拼多多店铺
            </button>
          )}
          <button
            className="button"
            disabled={disabled || !directory}
            onClick={() => {
              setDirectory(undefined);
              setVerified({});
              setError('');
              setReload((n) => n + 1);
            }}
          >
            刷新店铺
          </button>
        </div>
      </div>
      {pddAvailable && (addingPdd || pending) && (
        <section className="draft-review pdd-local-access" aria-label="拼多多独立登录">
          <strong>
            {pending ? '核对拼多多店铺 · ' + pending.name : '在本机连接拼多多商家后台'}
          </strong>
          <p>
            {pending
              ? '请在刚打开的官方窗口完成登录与验证，回到商家后台首页，再点下方按钮。系统会核对店名、店铺编号和操作员编号。'
              : '每家店使用独立窗口，登录状态由本机浏览器保存。请只在拼多多官方窗口输入账号和验证码。这里只绑定店铺，不创建商品。'}
          </p>
          <div className="pdd-local-actions">
            {!pending && (
              <input
                autoFocus
                aria-label="拼多多店铺全名"
                maxLength={80}
                placeholder="请输入后台显示的店铺全名"
                value={pddName}
                onChange={(e) => setPddName(e.target.value)}
                disabled={disabled}
              />
            )}
            {pending ? (
              <>
                <button
                  type="button"
                  className="button primary"
                  disabled={disabled}
                  onClick={() => void connectPdd('confirm')}
                >
                  已登录，核对并绑定
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={disabled}
                  onClick={() => void connectPdd('open')}
                >
                  返回拼多多窗口
                </button>
              </>
            ) : (
              <button
                type="button"
                className="button primary"
                disabled={disabled || !pddName.trim()}
                onClick={() => void connectPdd('open')}
              >
                打开官方登录页
              </button>
            )}
            <button
              type="button"
              className="button"
              disabled={disabled}
              onClick={() =>
                pending
                  ? void connectPdd('cancel')
                  : (setAddingPdd(false), setPddName(''), setError(''))
              }
            >
              取消绑定
            </button>
          </div>
        </section>
      )}
      {webDrafts && autoMakeRoom !== undefined && window.desktop.setAutoDraftRoom && (
        <label className="draft-room-policy">
          <input
            type="checkbox"
            checked={changing ?? autoMakeRoom}
            disabled={busy || changing !== undefined || !!checking}
            onChange={async (e) => {
              setChanging(e.target.checked);
              setError('');
              try {
                onWorkspace?.(await window.desktop.setAutoDraftRoom!(e.target.checked));
              } catch (error) {
                setError((error as Error).message);
              } finally {
                setChanging(undefined);
              }
            }}
          />
          <span>
            千牛同类目满额时自动腾出一个位置
            <small>
              仅在新草稿保存前触发。优先清理同款旧测试稿，其次选最早的旧稿。先备份再删除，无法核对时保留原稿。
            </small>
          </span>
        </label>
      )}
      {error && (
        <div className="error-message" role="alert">
          {error}
        </div>
      )}
      <section className="account-panel" aria-label="订单采集店铺">
        <header className="account-panel-head">
          <div className="account-panel-title">
            <h2 role="status">
              {directory?.collectorLocked
                ? locals
                  ? '已单独绑定 ' + locals + ' 家拼多多店铺，使用看板店铺需解锁'
                  : '指标看板连接已锁定，请在本机完成系统验证'
                : !directory
                  ? '正在读取店铺…'
                  : directory.status !== 'ready'
                    ? locals
                      ? '已单独绑定 ' + locals + ' 家拼多多店铺，暂未读取到指标看板'
                      : '无法读取店铺，请打开指标看板后刷新'
                    : directory.collectorOffline
                      ? '指标看板未连接，仅显示本地目录'
                      : `共 ${shops.length} 家店铺 · ${saved} 家已保存会话`}
            </h2>
          </div>
          {directory?.collectorLocked && directory.canCheckSession && (
            <UnlockOrderShops refresh={() => setReload((n) => n + 1)} />
          )}
        </header>
        {!!shops.length && (
          <div className="account-table-scroll">
            <table className="account-table">
              <thead>
                <tr>
                  <th>店铺名称</th>
                  <th>平台</th>
                  {sessions && <th>会话来源</th>}
                  <th>本机会话</th>
                  <th className="align-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {shops.map((shop) => (
                  <tr key={shop.id}>
                    <td>{shop.name}</td>
                    <td>{shop.channel}</td>
                    {sessions && (
                      <td>{shop.id.startsWith('localpdd:') ? '本机拼多多窗口' : '指标看板'}</td>
                    )}
                    <td>
                      <span className={verified[shop.id] ? 'status ready' : 'status neutral'}>
                        {verified[shop.id]
                          ? '已核对 ' + verified[shop.id]
                          : shop.session === 'saved'
                            ? '已保存 · 待核对'
                            : shop.session === 'missing'
                              ? '请在看板登录'
                              : shop.platform
                                ? '未核对'
                                : '仅展示'}
                      </span>
                    </td>
                    <td className="align-right">
                      {pddAvailable && shop.id.startsWith('localpdd:') && !pending && (
                        <button
                          type="button"
                          className="text-button"
                          disabled={disabled}
                          onClick={() => void connectPdd('open', shop.name)}
                        >
                          打开本店窗口
                        </button>
                      )}
                      {directory?.canCheckSession && shop.session === 'saved' ? (
                        <button
                          className="button row-action-btn"
                          disabled={disabled}
                          aria-label={'核对登录 ' + shop.name}
                          onClick={() => void check(shop)}
                        >
                          {checking === shop.id ? '正在核对…' : '核对登录'}
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
