import type { BitBrowserProfileInfo, Shop, ShopInput } from '../types';
import { type PlatformId } from '../platforms';

export function bitShopInput(
  name: string,
  platform: PlatformId,
  profile: BitBrowserProfileInfo,
  apiUrl?: string,
): ShopInput {
  return {
    platform,
    name,
    account: `bit_${profile.seq}_${profile.id.slice(0, 6)}`,
    password: '',
    loginMode: 'sms',
    browserProfile: {
      provider: 'bitbrowser',
      profileId: profile.id,
      profileSeq: profile.seq,
      profileName: profile.name,
      apiUrl,
    },
  };
}

export const maskAccount = (account: string) =>
  /^\d{11}$/.test(account) ? `${account.slice(0, 3)}****${account.slice(-4)}` : account;

export function shopBindMeta(shop: Shop, platformId: PlatformId, boundId: string) {
  if (boundId) {
    return { bound: true, label: `ID ${boundId}`, title: '已绑定后台店铺编号' };
  }
  if (shop.loginObservation?.status === 'verified' || shop.boundAt) {
    return {
      bound: true,
      label:
        platformId === 'taobao'
          ? '已核对千牛身份'
          : platformId === 'jd'
            ? '已核对京麦身份'
            : '已核对登录',
      title: '已通过后台身份核对',
    };
  }
  if (platformId === 'taobao') {
    return { bound: true, label: '按店名核对', title: '淘宝按千牛后台店铺名核对' };
  }
  if (platformId === 'jd') {
    return { bound: true, label: '按店名核对', title: '京东按京麦后台店铺名核对' };
  }
  return { bound: false, label: '待核对绑定', title: '尚未核对后台店铺绑定' };
}
