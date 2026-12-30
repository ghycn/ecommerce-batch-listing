import { completeJdGallery as fillGallery } from '../../src/jd-gallery';
export { galleryUrls } from '../../src/jd-gallery';

// DOM 的读取在 readJdPublic 中完成。只下载该次采集已经核对的商品介绍样式。
export async function completeJdGallery(doc, item) {
  const descriptor = item?.jdGallery;
  if (!descriptor) return;
  delete item.jdGallery;
  const url = doc.location.href;
  await fillGallery(item, descriptor, new AbortController().signal);
  if (url !== doc.location.href) throw Error('读取详情图时商品页已变化，请刷新重试');
}
