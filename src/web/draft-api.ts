import type { DesktopApi } from '../types';
import type { DraftClient } from './draft-client';
import { webRequest } from './requests';

// 网页草稿模式只复用已接入本机服务的接口。桌面预览代码新增方法时不能自动带入此模式。
const localActions = [
  'load',
  'onWorkspaceChanged',
  'onTaskChanged',
  'onEnvNotice',
  'collectionState',
  'onCollectionChanged',
  'collectProductLink',
  'cancelProductLink',
  'supplement',
  'saveProducts',
  'removeProducts',
  'exportProduct',
  'exportSavedProducts',
  'downloadTemplate',
  'listOrderShops',
  'pageScripts',
  'agentClis',
  'selectWebAgent',
  'updatePageScript',
] as const satisfies readonly (keyof DesktopApi)[];

// 生图页在浏览器中展示示例排版，单独列出可用的预览操作，没有保存密钥和入库能力。
const studioPreview = [
  'aiImageConfigGet',
  'aiImagePickRefImages',
  'aiImageImportRefPaths',
  'aiImagePickLocalResult',
  'aiImageGenerateTitles',
  'aiImagePlanSlots',
  'aiImageCancel',
  'aiImageDistillStyle',
  'aiImageDistillProductSuite',
  'aiImageGenerateSlot',
] as const satisfies readonly (keyof DesktopApi)[];

export function webDraftApi(shared: Partial<DesktopApi>, client: DraftClient): Partial<DesktopApi> {
  const methods = Object.fromEntries(
    [...localActions, ...studioPreview].map((name) => [name, shared[name]]),
  );
  const change = async (operation: string, input: unknown) =>
    (await client.request(operation, input)).workspace;
  const message = '本机网页版使用店铺会话，请在浏览器管理查看。';
  return {
    ...methods,
    browserConnection: async () => ({
      state: 'unsupported',
      message,
      httpAddress: '',
      wsAddress: '',
    }),
    bitbrowserList: async () => ({ available: false, message, apiUrl: '', profiles: [] }),
    aiImageCommitProduct: async () => {
      throw Error('生图预览不能写入真实商品库，请在商品资料中导入原图');
    },
    prepareTasks: async () => {
      throw Error('请从选店页面启动真实发品任务');
    },
    draftBackup: (id) => webRequest('draft-backup', id),
    recheckWebDraft: (id) => change('recheck', id),
    planWebDrafts: (input) => webRequest('draft-plan', input),
    setAutoDraftRoom: (enabled) => change('set-auto-room', enabled),
    startWebDrafts: (input, warehouse, skipBlocked) =>
      client.request(
        warehouse === true ? 'warehouse' : skipBlocked ? 'start-ready' : 'start',
        input,
      ),
    stopTasks: (shopId) => change('stop', shopId ?? null),
    runTasks: (ids) => change('resume', ids),
    resumeTask: (id) => change('resume', [id]),
    restartTask: (id) => change('restart', id),
    confirmTaskShop: (id) => change('confirm', id),
    updateTaskProduct: (id) => change('update', id),
    clearTaskRecords: (ids) => change('clear', ids),
    restoreTaskRecords: (ids) => change('restore', ids),
  };
}
