import { useEffect, useRef, useState } from 'react';
import { Store, Link2 } from 'lucide-react';
import type { BitBrowserProfileInfo, Shop, ShopBrowserProfile, ShopInput } from '../types';
import { resolveShopName, shopNeedsPassword } from '../domain';
import { accountKey, accountKind, normalizePddAccount } from '../shop-account';
import { BitBrowserPickerModal } from './BitBrowserManager';
import {
  DEFAULT_PLATFORM,
  PLATFORMS,
  PLATFORM_ORDER,
  normalizePlatform,
  platformMeta,
  type PlatformId,
} from '../platforms';
import { Modal } from '../ui/Modal';
export function ShopEditor({
  initial,
  shops = [],
  platform = DEFAULT_PLATFORM,
  onClose,
  onSaved,
  encryptionAvailable,
}: {
  initial?: Shop;
  /** 全部店铺列表，用于选窗弹窗显示哪些窗口已被其他店铺占用。 */
  shops?: Shop[];
  /** 新增店铺时的默认平台；已有店铺固定沿用自身平台。 */
  platform?: PlatformId;
  onClose: () => void;
  onSaved: (shopId: string) => Promise<void>;
  encryptionAvailable: boolean;
}) {
  const [chosenPlatform, setChosenPlatform] = useState<PlatformId>(() =>
    normalizePlatform(initial?.platform ?? platform),
  );
  const meta = platformMeta(chosenPlatform);
  const [form, setForm] = useState<ShopInput>({
    id: initial?.id,
    name: initial?.name || '',
    account: initial?.account || '',
    password: '',
  });
  const [browserMode, setBrowserMode] = useState<'extension' | 'bitbrowser'>(
    !initial || initial.browserProfile?.provider === 'bitbrowser' ? 'bitbrowser' : 'extension',
  );
  const [bitProfileId, setBitProfileId] = useState<string>(
    initial?.browserProfile?.profileId || '',
  );
  const [bitProfileSnap, setBitProfileSnap] = useState<{
    seq?: number;
    name?: string;
  }>({
    seq: initial?.browserProfile?.profileSeq,
    name: initial?.browserProfile?.profileName,
  });
  const [bitProfiles, setBitProfiles] = useState<BitBrowserProfileInfo[]>([]);
  const [bitAvailable, setBitAvailable] = useState(false);
  const [bitLoading, setBitLoading] = useState(false);
  const [bitNotice, setBitNotice] = useState('');
  const [bitPickerOpen, setBitPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [closing, setClosing] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  const loadBitProfiles = async () => {
    setBitLoading(true);
    setBitNotice('');
    try {
      const res = await window.desktop.bitbrowserList();
      setBitAvailable(Boolean(res.available));
      if (!res.available) {
        setBitProfiles([]);
        setBitNotice(res.message || '未检测到本机比特浏览器，请先启动比特浏览器客户端');
        return;
      }
      setBitProfiles(res.profiles || []);
      if (!res.profiles?.length) {
        setBitNotice(
          '比特浏览器已连接，但当前没有可用窗口，请先在比特浏览器中新建 Chrome 内核窗口',
        );
      }
    } catch (e) {
      setBitAvailable(false);
      setBitProfiles([]);
      setBitNotice((e as Error).message || '读取比特浏览器窗口列表失败');
    } finally {
      setBitLoading(false);
    }
  };

  useEffect(() => {
    if (browserMode === 'bitbrowser') {
      void loadBitProfiles();
    }
  }, [browserMode]);

  const initialMode =
    initial?.browserProfile?.provider === 'bitbrowser' ? 'bitbrowser' : 'extension';
  const dirty =
    form.name !== (initial?.name || '') ||
    form.account !== (initial?.account || '') ||
    !!form.password ||
    browserMode !== initialMode ||
    (browserMode === 'bitbrowser' && bitProfileId !== (initial?.browserProfile?.profileId || ''));
  const requestClose = () => {
    if (!busy) dirty ? setClosing(true) : onClose();
  };
  const account = normalizePddAccount(form.account);
  const kind = accountKind(account);
  const normalizeNotice =
    form.account.trim() && account !== form.account.trim() ? `将保存为「${account}」` : '';
  const kindNotice = {
    'main:sub': '子账号登录（主账号:子账号）',
    mobile: '主账号登录 · 手机号',
    'numeric-id': '主账号登录 · 数字 ID',
    email: '主账号登录 · 邮箱',
    plain: '',
  }[kind];
  const accountHint = [normalizeNotice, kindNotice].filter(Boolean).join(' · ');
  // 抖店用手机号时只能短信验证码登录，后台也是按 sms 存的，这里就别再要密码了。
  const douyinSms = !shopNeedsPassword(chosenPlatform, account);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      let browserProfile: ShopBrowserProfile | null = null;
      if (browserMode === 'bitbrowser') {
        const picked = bitProfiles.find((p) => p.id === bitProfileId);
        if (!bitProfileId) {
          throw Error('请选择要绑定的比特浏览器 Chrome 窗口');
        }
        if (picked && !picked.cdpSupported) {
          throw Error('所选比特窗口不是 Chrome 内核，暂不支持免扩展直连，请改选 Chrome 内核窗口');
        }
        browserProfile = {
          provider: 'bitbrowser',
          profileId: bitProfileId,
          profileSeq: picked?.seq ?? bitProfileSnap.seq ?? initial?.browserProfile?.profileSeq,
          profileName: picked?.name ?? bitProfileSnap.name ?? initial?.browserProfile?.profileName,
        };
      }
      const name = resolveShopName(form.name);
      const workspace = await window.desktop.saveShop({
        ...form,
        name,
        account,
        password: douyinSms ? '' : form.password,
        platform: chosenPlatform,
        browserProfile,
        ...(chosenPlatform === 'douyin' ? { loginMode: douyinSms ? 'sms' : 'password' } : {}),
      });
      setForm((f) => ({ ...f, password: '' }));
      // 服务端会把账号归一化，回查必须按归一化键，不能拿原文比。
      const saved = workspace.shops.find(
        (shop) => accountKey(shop.account) === accountKey(account),
      );
      if (!saved) throw Error('店铺已保存，请重新打开店铺管理核对');
      await onSaved(saved.id);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Modal
        title={initial ? '编辑店铺' : '添加店铺'}
        onClose={requestClose}
        busy={busy}
        open={!closing && !bitPickerOpen}
      >
        <form ref={formRef} onSubmit={submit}>
          <div className="modal-body shop-form compact-shop-form">
            <div className="shop-form-platform">
              <span className="platform-icon">
                <Store size={18} />
              </span>
              <h3>{meta.label}店铺</h3>
            </div>
            {!initial ? (
              <div className="platform-choice" role="radiogroup" aria-label="店铺平台">
                {PLATFORM_ORDER.map((id) => (
                  <button
                    type="button"
                    key={id}
                    role="radio"
                    aria-checked={chosenPlatform === id}
                    className={`platform-option ${chosenPlatform === id ? 'active' : ''}`}
                    disabled={busy || !PLATFORMS[id].enabled}
                    onClick={() => setChosenPlatform(id)}
                  >
                    <strong>{PLATFORMS[id].label}</strong>
                    <small>
                      {!PLATFORMS[id].enabled
                        ? '暂未开放'
                        : PLATFORMS[id].draftPublishing
                          ? '可保存商品草稿'
                          : '适配中：仅登录与核对'}
                    </small>
                  </button>
                ))}
              </div>
            ) : null}
            {!meta.enabled || !meta.draftPublishing ? (
              <p className="quiet-note">
                {!meta.enabled ? `${meta.label}暂未开放` : meta.draftPendingMessage}
              </p>
            ) : null}
            {error ? (
              <div className="error-message" role="alert">
                {error}
              </div>
            ) : null}
            <fieldset disabled={busy || !meta.enabled}>
              <label>
                店铺名称
                <input
                  data-autofocus
                  value={form.name}
                  required
                  maxLength={50}
                  placeholder={meta.namePlaceholder}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                />
              </label>
              <label>
                登录账号
                <input
                  value={form.account}
                  required
                  maxLength={100}
                  autoComplete="username"
                  aria-describedby={!initial ? 'account-format' : undefined}
                  placeholder={meta.accountExample}
                  onChange={(e) => setForm((f) => ({ ...f, account: e.target.value }))}
                />
              </label>
              {douyinSms ? (
                <p className="quiet-note" id="douyin-sms-note">
                  手机号登录用短信验证码，不用密码：执行时会打开浏览器，点「发送验证码」后由你输入验证码。
                </p>
              ) : (
                <label>
                  登录密码
                  <input
                    value={form.password}
                    type="password"
                    required={!initial || initial.account !== form.account}
                    maxLength={256}
                    autoComplete="new-password"
                    placeholder={initial ? '留空保留已保存密码' : '填写该账号的登录密码'}
                    onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                  />
                </label>
              )}
              <label>
                连接方式
                <select
                  value={browserMode}
                  onChange={(e) =>
                    setBrowserMode(e.target.value === 'bitbrowser' ? 'bitbrowser' : 'extension')
                  }
                >
                  <option value="bitbrowser">比特浏览器（默认 · 免扩展 CDP 直连）</option>
                  <option value="extension">系统浏览器（扩展兼容模式）</option>
                </select>
              </label>
              {browserMode === 'bitbrowser' ? (
                <div className="shop-form-row">
                  <span className="shop-form-label">比特窗口</span>
                  <div className="shop-bit-field">
                    {(() => {
                      const picked = bitProfiles.find((p) => p.id === bitProfileId);
                      const seq =
                        picked?.seq ?? bitProfileSnap.seq ?? initial?.browserProfile?.profileSeq;
                      const winName =
                        picked?.name || bitProfileSnap.name || initial?.browserProfile?.profileName;
                      return (
                        <div
                          className={`shop-bit-selector-card ${bitProfileId ? 'is-picked' : ''}`}
                        >
                          {bitProfileId ? (
                            <div className="shop-bit-selected-info">
                              <span className="bit-seq-badge">
                                {seq !== undefined ? `Bit #${seq}` : 'Bit'}
                              </span>
                              <div className="shop-bit-selected-copy">
                                <strong>{winName || bitProfileId}</strong>
                                <span>
                                  {picked?.running
                                    ? `运行中${picked.debugPort ? ` · :${picked.debugPort}` : ''}`
                                    : picked?.remark ||
                                      (bitLoading ? '正在同步窗口状态…' : '已选择免扩展直连窗口')}
                                </span>
                              </div>
                            </div>
                          ) : (
                            <div className="shop-bit-empty-copy">
                              <strong>
                                {bitLoading
                                  ? '正在读取本机比特浏览器窗口…'
                                  : '尚未选择比特浏览器窗口'}
                              </strong>
                              <span>
                                {bitAvailable
                                  ? `本机共检测到 ${bitProfiles.length} 个窗口，点右侧按钮搜索并选择`
                                  : bitNotice || '启动比特浏览器客户端后可搜索并绑定窗口'}
                              </span>
                            </div>
                          )}
                          <button
                            type="button"
                            className={`button ${bitProfileId ? '' : 'primary'}`}
                            disabled={busy}
                            onClick={() => {
                              setBitPickerOpen(true);
                              void loadBitProfiles();
                            }}
                          >
                            <Link2 size={14} strokeWidth={1.75} aria-hidden="true" />
                            {bitProfileId ? '更换窗口' : '选择窗口'}
                          </button>
                        </div>
                      );
                    })()}
                    <span className="shop-field-hint">
                      {bitNotice || '支持按编号、名称、备注搜索；仅 Chrome 内核窗口支持免扩展直连'}
                    </span>
                  </div>
                </div>
              ) : null}
            </fieldset>
            <div className="shop-form-footnotes">
              {accountHint || !initial ? (
                <p className="quiet-note" id="account-format">
                  {accountHint || meta.accountHint}
                </p>
              ) : null}
              {initial?.mallId && initial?.userId ? (
                <p className="quiet-note">
                  已绑定后台店铺 {initial.mallId} · 账号 {initial.userId}
                  ；核对时比较这两个编号，不再看页面文字。更换登录账号后需重新登录核对一次。
                </p>
              ) : null}
              {douyinSms ? (
                <p className="quiet-note">
                  同一手机号可以存多家抖店：每家单独一条记录，靠「核对登录」按浏览器当前店铺记住编号；
                  两家都还没核对过时会先挡住第二条，避免之后互相抢。
                </p>
              ) : null}
              <p className="quiet-note">
                {douyinSms
                  ? '本机不保存这个账号的密码；登录状态靠浏览器里的抖店后台。'
                  : encryptionAvailable
                    ? initial
                      ? '密码由系统加密保存；留空保留原密码，更换账号需重填。'
                      : '密码由系统加密保存在本机，列表中不会显示。'
                    : '系统加密服务不可用，暂时无法保存新密码。'}
              </p>
            </div>
          </div>
          <footer className="modal-foot">
            <span />
            <div className="button-group">
              <button type="button" className="button" onClick={requestClose} disabled={busy}>
                取消
              </button>
              <button
                className="button primary"
                type="submit"
                disabled={busy || !meta.enabled || (!encryptionAvailable && !!form.password)}
              >
                {busy ? '保存中…' : '保存店铺'}
              </button>
            </div>
          </footer>
        </form>
      </Modal>
      {bitPickerOpen ? (
        <BitBrowserPickerModal
          title={
            form.name.trim() ? `为「${form.name.trim()}」选择浏览器编号` : '选择比特浏览器窗口'
          }
          shopName={form.name.trim() || initial?.name || '新建店铺'}
          shopAccount={form.account.trim() || initial?.account || ''}
          platform={chosenPlatform}
          currentProfileId={bitProfileId || undefined}
          shops={shops}
          excludeShopId={initial?.id}
          profiles={bitProfiles}
          available={bitAvailable}
          loading={bitLoading}
          errorMessage={bitNotice}
          confirmLabel="确认选择"
          onRefresh={loadBitProfiles}
          onConfirm={(profile) => {
            setBitProfileId(profile.id);
            setBitProfileSnap({ seq: profile.seq, name: profile.name });
            setBitPickerOpen(false);
          }}
          onClose={() => setBitPickerOpen(false)}
        />
      ) : null}
      {closing ? (
        <Modal
          title="店铺信息尚未保存"
          role="alertdialog"
          onClose={() => setClosing(false)}
          footer={
            <div className="close-actions">
              <button className="button" data-autofocus onClick={() => setClosing(false)}>
                继续填写
              </button>
              <button className="button danger-text" onClick={onClose}>
                放弃修改
              </button>
              <button
                className="button primary"
                onClick={() => {
                  setClosing(false);
                  formRef.current?.requestSubmit();
                }}
              >
                保存店铺
              </button>
            </div>
          }
        >
          <div className="modal-body">
            <p>关闭将丢失本次填写的账号和密码。可以保存店铺，或返回继续填写。</p>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
