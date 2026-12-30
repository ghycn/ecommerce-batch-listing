import { ArchivedRecord } from './drafts/ArchivedRecord';
import { MaterialReview } from './products/MaterialReview';
import {
  chooseMaterialFiles,
  droppedMaterialFiles,
  prepareMaterialSet,
  type MaterialSet,
} from './web/web-materials';
import { DraftReview } from './drafts/DraftReview';
import type { WebDraftIssue } from './types';
import { lazy, Suspense, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowRight,
  Boxes,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  ClipboardList,
  Download,
  FileSpreadsheet,
  FolderOpen,
  Globe,
  HardDrive,
  Inbox,
  LoaderCircle,
  Search,
  Settings as SettingsIcon,
  Sparkles,
  Store,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  BitBrowserListResult,
  BrowserConnectionStatus,
  EnvCheckReport,
  Product,
  Shop,
  ShopBrowserProfile,
  TaskUpdate,
  Workspace,
  UpdateState,
} from './types';
import { AppUpdates } from './settings/AppUpdates';
import { webDebug, webDrafts, webSimulation } from './dev-mode';
import { WebShopDirectory } from './shops/WebShopDirectory';
import { ShopCollection } from './collection/ShopCollection';
import { TaskRecords } from './drafts/TaskRecords';
import { TaskProgress } from './drafts/TaskProgress';
import { taskIsHistory } from './task-progress';
import { useBatchProgress } from './drafts/useBatchProgress';
import { AgentSettings } from './agent/AgentSettings';
import { AiCopilotDrawer } from './agent/AiCopilotDrawer';
import { DiagnosticReportModal } from './settings/DiagnosticReportModal';
import { AiImageProviderModal } from './images/AiImageProviderModal';
import { TaskAssistant } from './drafts/TaskAssistant';
import { WebSettings } from './settings/WebSettings';
import { ShopLogin } from './shops/ShopLogin';
import { BrowserSetup } from './settings/BrowserSetup';
import { BitBrowserManager, BitBrowserPickerModal } from './shops/BitBrowserManager';
import { Settings } from './settings/Settings';
import { EnvCheckDialog } from './settings/EnvCheck';
import {
  DOUYIN_TEMPLATE_FORMAT,
  JD_TEMPLATE_FORMAT,
  TAOBAO_TEMPLATE_FORMAT,
  isLinkProduct,
  linkTarget,
  isJdProduct,
  lowestPrice,
  problems,
} from './domain';
import { preflightNotice } from './product-checks';
import {
  DEFAULT_PLATFORM,
  PLATFORM_ORDER,
  normalizePlatform,
  platformMeta,
  type PlatformId,
} from './platforms';
import { retargetProduct } from './product-links';
import { indexProducts, listProducts } from './product-list';
import { mergeWorkspace, applyTaskUpdate } from './workspace-state';
import { TemplateDownload } from './products/TemplateDownload';
import { SandboxTest } from './settings/SandboxTest';
import { Modal } from './ui/Modal';
import { ProductTable } from './products/ProductTable';
import { Recognition } from './products/Recognition';
import { ShopManagement } from './shops/ShopManagement';
import { ShopEditor } from './shops/ShopEditor';
import { ShopPicker, type ShopPickerSelection } from './shops/ShopPicker';

type Page =
  'products' | 'ai-image' | 'shops' | 'browsers' | 'tasks' | 'collection' | 'settings' | 'sandbox';
const AiImageStudio = lazy<typeof import('./images/AiImageStudio').AiImageStudio>(() =>
  import('./images/AiImageStudio')
    .then((m) => ({ default: m.AiImageStudio }))
    .catch(() => ({
      default: () => (
        <div role="alert" className="error-message">
          生图工作台暂时无法加载。可以继续查看商品和执行记录，保存手头的资料后再刷新网页。
        </div>
      ),
    })),
);
const pages: Record<Page, string> = {
  products: '商品资料',
  'ai-image': 'AI 生图',
  shops: '店铺管理',
  browsers: '浏览器管理',
  tasks: '执行记录',
  collection: '店铺商品采集',
  settings: '设置',
  sandbox: '隔离测试',
};
const initial: Workspace = {
  products: [],
  shops: [],
  tasks: [],
  version: '',
  encryptionAvailable: false,
};
export default function App() {
  const [data, setData] = useState(initial);
  const [page, setPage] = useState<Page>(webDebug ? 'collection' : 'products');
  const [studioVisited, setStudioVisited] = useState(false);
  useEffect(() => {
    if (page === 'ai-image') setStudioVisited(true);
  }, [page]);
  const [search, setSearch] = useState('');
  const deferred = useDeferredValue(search);
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState(new Set<string>());
  const [pending, setPending] = useState<Product[] | null>(null);
  const [materials, setMaterials] = useState<MaterialSet | null>(null);
  const [materialProgress, setMaterialProgress] = useState('');
  const materialAbort = useRef<AbortController | null>(null);
  const [pendingAutoPickIds, setPendingAutoPickIds] = useState<string[]>([]);
  const [activeShopId, setActiveShopId] = useState('');
  const [loginShop, setLoginShop] = useState<Shop | null>(null);
  const [browserStatus, setBrowserStatus] = useState<BrowserConnectionStatus | null>(null);
  const [bitStatus, setBitStatus] = useState<BitBrowserListResult | null>(null);
  const [browserSetup, setBrowserSetup] = useState(false);
  const [checkingBrowser, setCheckingBrowser] = useState(false);
  const [agentSettings, setAgentSettings] = useState(false);
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [diagnosticCtx, setDiagnosticCtx] = useState<{
    taskId?: string;
    platform?: PlatformId;
    categoryPath?: string;
  } | null>(null);
  const [aiImageSettingsOpen, setAiImageSettingsOpen] = useState(false);
  const [shopEditor, setShopEditor] = useState<Shop | 'new' | null>(null);
  const [quickBindShop, setQuickBindShop] = useState<Shop | null>(null);
  const [newShopPlatform, setNewShopPlatform] = useState<PlatformId>(DEFAULT_PLATFORM);
  // 批量修正资料期间保持原选店弹窗和顺序。只保留本次选择，重新读取最新商品版本。
  const [pickerIds, setPickerIds] = useState<string[] | null>(null);
  const picking = pickerIds !== null;
  const [help, setHelp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');
  const [fatal, setFatal] = useState('');
  const [listPage, setListPage] = useState(0);
  const [savingTemplate, setSavingTemplate] = useState<'blank' | 'example' | null>(null);
  const [templatePlatform, setTemplatePlatform] = useState<PlatformId>(DEFAULT_PLATFORM);
  const [updatesOpen, setUpdatesOpen] = useState(false);
  const [envNotice, setEnvNotice] = useState<EnvCheckReport | null>(null);
  const [updateState, setUpdateState] = useState<UpdateState | null>(null);
  const hasNewUpdate = !!updateState?.release;
  const showUpdates = () => {
    setUpdatesOpen(true);
    if (data.version) {
      try {
        localStorage.setItem('goods-update-notes-seen', data.version);
      } catch {
        /* Optional local read state. */
      }
    }
  };
  const [exportingId, setExportingId] = useState('');
  const [updatingPlatformId, setUpdatingPlatformId] = useState('');
  const [previewProduct, setPreviewProduct] = useState<Product | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [shareMode, setShareMode] = useState(false);
  const [shareIds, setShareIds] = useState(new Set<string>());
  const [deleteTarget, setDeleteTarget] = useState<Product[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  useEffect(() => {
    if (webDrafts || !window.desktop) return;
    let alive = true;
    const off = window.desktop.onUpdateChanged((state) => {
      if (alive) setUpdateState(state);
    });
    void window.desktop
      .updateState()
      .then((state) => {
        if (alive) setUpdateState(state);
      })
      .catch(() => {});
    return () => {
      alive = false;
      off();
    };
  }, []);
  const [archivedId, setArchivedId] = useState('');
  const archived = archivedId
    ? data.tasks.find((task) => task.id === archivedId && task.clearedAt)
    : undefined;
  const latestUpdates = useRef(new Map<string, TaskUpdate>());
  const browserCheck = useRef<Promise<BrowserConnectionStatus> | null>(null);
  const checkBrowser = async (showMissing = false, silent = false) => {
    if (webDrafts) return;
    if (!silent) setCheckingBrowser(true);
    const request = browserCheck.current || window.desktop.browserConnection();
    browserCheck.current = request;
    const bitReq = window.desktop.bitbrowserList?.().catch((): BitBrowserListResult => ({
      available: false,
      message: '未检测到本机比特浏览器',
      apiUrl: 'http://127.0.0.1:54345',
      profiles: [],
    }));
    try {
      const [status, bit] = await Promise.all([request, bitReq]);
      setBrowserStatus(status);
      if (bit) setBitStatus(bit);
      // 默认优先使用比特浏览器通道：比特在线时不再弹出旧版扩展安装引导。
      if (showMissing && !bit?.available && status.state !== 'ready') setBrowserSetup(true);
    } catch {
      const bit = await bitReq;
      if (bit) setBitStatus(bit);
      setBrowserStatus({
        state: 'service_unavailable',
        message: '连接检测未完成，请重新检测。',
        httpAddress: 'http://127.0.0.1:10086',
        wsAddress: 'ws://127.0.0.1:10086/ws',
      });
      if (showMissing && !bit?.available) setBrowserSetup(true);
    } finally {
      if (browserCheck.current === request) browserCheck.current = null;
      if (!silent) setCheckingBrowser(false);
    }
  };
  const showBrowserSetup = () => {
    setBrowserSetup(true);
    void checkBrowser();
  };
  const acceptWorkspace = (incoming: Workspace) =>
    setData((previous) => mergeWorkspace(previous, incoming, latestUpdates.current));
  const refresh = async () => {
    const workspace = await window.desktop.load();
    acceptWorkspace(workspace);
    return workspace;
  };
  useEffect(() => {
    if (!window.desktop) {
      setFatal('请从电商批量上架助手桌面应用打开，此页面需要本机文件与数据服务。');
      setLoading(false);
      return;
    }
    let alive = true;
    const unsubscribe = window.desktop.onTaskChanged((update) => {
      const last = latestUpdates.current.get(update.id);
      if (last && (last.revision || 0) >= (update.revision || 0)) return;
      latestUpdates.current.set(update.id, update);
      if (
        alive &&
        (update.error?.code === 'browser_unavailable' ||
          update.error?.message.includes('浏览器连接已断开')) &&
        update.error?.message !== last?.error?.message
      )
        void checkBrowser(false);
      if (alive) setData((previous) => applyTaskUpdate(previous, update));
    });
    const unsubWorkspace = window.desktop.onWorkspaceChanged?.((ws) => {
      if (alive) acceptWorkspace(ws);
    });
    void window.desktop
      .load()
      .then((d) => {
        if (alive) acceptWorkspace(d);
      })
      .catch((e) => {
        if (alive) setFatal(e.message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    void checkBrowser(false);
    const refreshConnection = () => {
      if (alive && document.visibilityState === 'visible') void checkBrowser(false, true);
    };
    if (!webDrafts) window.addEventListener('focus', refreshConnection);
    const connectionTimer = webDrafts ? undefined : window.setInterval(refreshConnection, 15000);
    return () => {
      alive = false;
      unsubscribe();
      unsubWorkspace?.();
      window.removeEventListener('focus', refreshConnection);
      window.clearInterval(connectionTimer);
    };
  }, []);
  const {
    progress,
    progressIds,
    openProgress,
    progressOpen,
    setProgressOpen,
    canLaunchAnotherShop,
    running,
    preparing,
  } = useBatchProgress(data, loading || !!fatal, () => setPage('products'));
  // 主进程在「首次安装 / 版本变化」后自动自检，不合格就直接弹出来，别等任务失败。
  useEffect(() => {
    return window.desktop.onEnvNotice((report) => setEnvNotice(report));
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 5500);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (e.repeat) return;
        const inputs = Array.from(
          document.querySelectorAll<HTMLInputElement>('.search input:not(:disabled)'),
        );
        const visibleInput = inputs.find((el) => el.offsetParent !== null);
        if (visibleInput && !e.shiftKey) {
          visibleInput.focus();
          visibleInput.select();
        } else setCopilotOpen((v) => !v);
      } else if (e.key === 'Escape' && previewProduct) {
        setPreviewProduct(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewProduct]);
  useEffect(() => {
    setListPage(0);
  }, [filter, deferred]);
  const catalog = useMemo(
    () => indexProducts(data.products, webDrafts, data.shops),
    [data.products, data.shops],
  );
  const {
    readyCount,
    visible,
    pageCount,
    currentPage,
    rows,
    chosen: readySelection,
  } = useMemo(
    () => listProducts(catalog, deferred, filter, listPage, selected),
    [catalog, deferred, filter, listPage, selected],
  );
  const chosen = useMemo(() => {
    if (!pickerIds) return readySelection;
    const byId = new Map(data.products.map((p) => [p.id, p]));
    return pickerIds.flatMap((id) => byId.get(id) ?? []);
  }, [data.products, pickerIds, readySelection]);
  const checkedIds = shareMode ? shareIds : selected;
  const selectionCount = shareMode ? shareIds.size : chosen.length;
  const shareFiles = async () => {
    setExportingId('selection');
    try {
      if (await window.desktop.exportSavedProducts([...shareIds])) {
        setNotice(shareIds.size === 1 ? '含图 Excel 已导出' : '含图 Excel 已打包为 ZIP');
        setShareIds(new Set());
        setShareMode(false);
      }
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setExportingId('');
    }
  };
  const changeProductPlatform = async (product: Product, nextPlatform: PlatformId) => {
    if (updatingPlatformId) return;
    setUpdatingPlatformId(product.id);
    try {
      const formatMap: Record<PlatformId, string> = {
        pdd: '运营模板 v3',
        taobao: TAOBAO_TEMPLATE_FORMAT,
        douyin: DOUYIN_TEMPLATE_FORMAT,
        jd: JD_TEMPLATE_FORMAT,
      };
      const boundShop =
        data.shops.find((s) => s.id === product.shopId) ||
        data.shops.find((s) => s.name.trim() === product.expectedShop.trim());
      const mismatchedShop = boundShop && normalizePlatform(boundShop.platform) !== nextPlatform;
      const updated: Product = webDrafts
        ? retargetProduct(product, nextPlatform)
        : {
            ...structuredClone(product),
            templateFormat: formatMap[nextPlatform],
            ...(nextPlatform === 'jd' && !product.jd
              ? { jd: { packListing: '商品本体×1', deliveryTime: '48小时', shelfTime: '保存草稿' } }
              : {}),
            ...(mismatchedShop ? { shopId: undefined, expectedShop: '' } : {}),
          };
      await window.desktop.saveProducts([updated]);
      await refresh();
      setNotice(
        nextPlatform === 'jd'
          ? '已切换到京东，请复核京麦类目、品牌、规格、价格和运费模板'
          : `已将「${product.title || product.code}」设为${platformMeta(nextPlatform).label}`,
      );
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setUpdatingPlatformId('');
    }
  };
  const handleImportResult = (
    result: { products: Product[]; failures: { file: string; reason: string }[] } | null,
  ) => {
    if (!result) return;
    if (result.products.length) setPending(result.products);
    if (result.failures.length) {
      const first = result.failures[0];
      setNotice(
        result.products.length
          ? `${result.failures.length} 份资料未通过，其余已导入。第一份「${first.file}」：${first.reason}`
          : `${result.failures.length} 份资料都未通过。第一份「${first.file}」：${first.reason}`,
      );
    } else {
      const checks = preflightNotice(result.products);
      if (checks) setNotice(checks);
    }
  };
  const importWeb = async (files: ReturnType<typeof chooseMaterialFiles>) => {
    if (busy) return;
    setBusy(true);
    const controller = new AbortController();
    materialAbort.current = controller;
    try {
      const chosen = await files;
      if (!chosen.length) return;
      setMaterialProgress('正在整理本地商品资料…');
      const result = await prepareMaterialSet(chosen, controller.signal, setMaterialProgress);
      controller.signal.throwIfAborted();
      if (!result.groups.length && !result.failures.length) {
        setPendingAutoPickIds(result.products.map((p) => p.id));
        setPending(result.products);
      } else setMaterials(result);
    } catch (e) {
      setNotice(controller.signal.aborted ? '素材导入已取消' : (e as Error).message);
    } finally {
      materialAbort.current = null;
      setMaterialProgress('');
      setBusy(false);
    }
  };
  const importData = async (kind: 'excel' | 'folder') => {
    if (busy) return;
    if (webDebug) return importWeb(chooseMaterialFiles(kind));
    setBusy(true);
    try {
      handleImportResult(await window.desktop.importData(kind));
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const importDropped = async (files: File[]) => {
    if (busy || !files.length) return;
    setBusy(true);
    try {
      handleImportResult(await window.desktop.importDroppedFiles(files));
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const toggle = (ids: string[], checked: boolean) => {
    const setChecked = shareMode ? setShareIds : setSelected;
    setChecked((old) => {
      const next = new Set(old);
      for (const id of ids) checked ? next.add(id) : next.delete(id);
      return next;
    });
  };
  const download = async (kind: 'blank' | 'example') => {
    if (savingTemplate) return;
    setSavingTemplate(kind);
    try {
      if (await window.desktop.downloadTemplate(kind, templatePlatform))
        setNotice(
          `${platformMeta(templatePlatform).label}${
            kind === 'example'
              ? '填写示例已保存，内含示例数据和图片，供填写时参考'
              : '空白 Excel 模板已保存，填写后可从“上传 Excel”导入'
          }`,
        );
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setSavingTemplate(null);
    }
  };
  const downloadButtons = (
    <div className="template-actions">
      <div className="template-platform" role="group" aria-label="模板平台">
        {PLATFORM_ORDER.map((id) => (
          <button
            key={id}
            type="button"
            className={templatePlatform === id ? 'active' : undefined}
            aria-pressed={templatePlatform === id}
            disabled={!platformMeta(id).enabled}
            title={!platformMeta(id).enabled ? `${platformMeta(id).label}暂未开放` : undefined}
            onClick={() => setTemplatePlatform(id)}
          >
            {platformMeta(id).label}
            {!platformMeta(id).enabled ? '（暂未开放）' : ''}
          </button>
        ))}
      </div>
      <div className="button-group">
        <button
          className="button primary"
          disabled={!!savingTemplate || loading || !!fatal}
          aria-busy={savingTemplate === 'blank'}
          onClick={() => download('blank')}
        >
          <Download size={16} strokeWidth={1.75} aria-hidden="true" />
          {savingTemplate === 'blank' ? '正在保存模板…' : '下载 Excel 模板'}
        </button>
        <button
          className="button"
          disabled={!!savingTemplate || loading || !!fatal}
          aria-busy={savingTemplate === 'example'}
          onClick={() => download('example')}
        >
          <Download size={16} strokeWidth={1.75} aria-hidden="true" />
          {savingTemplate === 'example' ? '正在保存示例…' : '下载填写示例'}
        </button>
      </div>
    </div>
  );
  const openDraftIssue = (issue: WebDraftIssue) => {
    if (picking && issue.kind === 'blocked' && !issue.taskId) {
      const item = chosen.find((p) => p.id === issue.productId);
      if (item) {
        setPending([structuredClone(item)]);
        return;
      }
    }
    if (issue.taskId && data.tasks.some((task) => task.id === issue.taskId && task.clearedAt)) {
      setArchivedId(issue.taskId);
      return;
    }
    setPickerIds(null);
    if (issue.taskId) {
      const original = data.tasks.find((t) => t.id === issue.taskId);
      if (!original) {
        setPage('tasks');
        setNotice('本机未找到原任务，请刷新执行记录并核对草稿');
      } else openProgress([issue.taskId]);
    } else if (issue.kind === 'session') setPage('shops');
    else {
      const item = data.products.find((p) => p.id === issue.productId);
      setPage('products');
      if (!item) return;
      if (issue.kind === 'paused' || issue.kind === 'unselected') {
        setSelected(new Set([item.id]));
        setPickerIds([item.id]);
      } else {
        setPendingAutoPickIds([item.id]);
        setPending([structuredClone(item)]);
      }
    }
  };
  const startProducts = async (selections: ShopPickerSelection[], warehouse = false) => {
    try {
      if (webDrafts) {
        const { workspace, taskIds } = await window.desktop.startWebDrafts!(
          {
            products: chosen.map(({ id, savedAt }) => ({ id, savedAt })),
            selections,
          },
          warehouse,
          !warehouse,
        );
        acceptWorkspace(workspace);
        setPickerIds(null);
        setSelected(new Set());
        if (taskIds.length) openProgress(taskIds, true);
        else setPage('tasks');
        const skipped = warehouse ? 0 : workspace.webDraftReport?.issues.length || 0;
        setNotice(
          warehouse
            ? '已启动入仓或待售任务，不会开售'
            : taskIds.length
              ? '已启动 ' +
                taskIds.length +
                ' 项草稿任务' +
                (skipped ? '，跳过 ' + skipped + ' 项，详见执行记录' : '，不会发布商品')
              : '本批未创建草稿，请查看执行记录中的处理建议',
        );
        return;
      }
      const productIds = chosen.map((p) => p.id);
      const allTaskIds: string[] = [];
      let latestWorkspace = data;
      for (const item of selections) {
        const prepared = await window.desktop.prepareTasks({
          shopId: item.shopId,
          productIds,
          listingRule: item.listingRule,
        });
        latestWorkspace = prepared.workspace;
        allTaskIds.push(...prepared.taskIds);
      }
      acceptWorkspace(latestWorkspace);
      setPickerIds(null);
      setSelected(new Set());
      openProgress(allTaskIds, true);
      try {
        acceptWorkspace(await window.desktop.runTasks(allTaskIds));
        setNotice(
          webDebug
            ? '已开始模拟上架，不会提交到真实店铺'
            : selections.length > 1
              ? `已并发启动 ${selections.length} 家店铺填写商品并保存草稿`
              : '已开始在已连接浏览器填写商品并保存草稿',
        );
      } catch (e) {
        setNotice((e as Error).message);
        if ((e as Error).message.includes('浏览器连接未就绪')) await checkBrowser(true);
      }
    } catch (e) {
      if ((e as Error).message.includes('浏览器连接未就绪')) await checkBrowser(true);
      throw e;
    }
  };
  const confirmDeleteProducts = async () => {
    if (!deleteTarget?.length || deleting) return;
    const ids = deleteTarget.map((p) => p.id);
    const idSet = new Set(ids);
    setDeleting(true);
    setDeleteError('');
    try {
      const ws = await window.desktop.removeProducts(ids);
      acceptWorkspace(ws);
      setSelected((cur) => {
        const next = new Set(cur);
        ids.forEach((id) => next.delete(id));
        return next;
      });
      setShareIds((cur) => {
        const next = new Set(cur);
        ids.forEach((id) => next.delete(id));
        return next;
      });
      if (previewProduct && idSet.has(previewProduct.id)) setPreviewProduct(null);
      setDeleteTarget(null);
      setNotice(
        ids.length === 1
          ? `已删除商品「${deleteTarget[0].title || deleteTarget[0].code}」`
          : `已删除 ${ids.length} 件商品资料`,
      );
    } catch (e) {
      setDeleteError((e as Error).message || '删除失败，请重试');
    } finally {
      setDeleting(false);
    }
  };
  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
              <rect x="2.5" y="2.5" width="6.5" height="6.5" rx="1.6" fill="currentColor" />
              <rect
                x="11"
                y="2.5"
                width="6.5"
                height="6.5"
                rx="1.6"
                fill="currentColor"
                opacity="0.55"
              />
              <rect
                x="2.5"
                y="11"
                width="6.5"
                height="6.5"
                rx="1.6"
                fill="currentColor"
                opacity="0.55"
              />
              <rect x="11" y="11" width="6.5" height="6.5" rx="1.6" fill="currentColor" />
            </svg>
          </span>
          <div>
            <strong>电商批量上架助手</strong>
            <span>多店商品工作台</span>
          </div>
        </div>
        <div className="sidebar-scroll">
          <nav aria-label="主导航">
            {(
              [
                {
                  title: '商品',
                  items: [
                    { id: 'products', Icon: Boxes },
                    { id: 'ai-image', Icon: Sparkles },
                    { id: 'collection', Icon: Download },
                  ],
                },
                {
                  title: '店铺与执行',
                  items: [
                    { id: 'shops', Icon: Store },
                    { id: 'browsers', Icon: Globe },
                    { id: 'tasks', Icon: ClipboardList },
                  ],
                },
                {
                  title: '系统',
                  items: [{ id: 'settings', Icon: SettingsIcon }],
                },
              ] as const
            ).map((group) => (
              <div className="nav-group" key={group.title}>
                <div className="nav-group-title">{group.title}</div>
                {group.items.map(({ id, Icon }) => {
                  const isActive = page === id || (id === 'settings' && page === 'sandbox');
                  return (
                    <button
                      key={id}
                      className={`nav-item ${isActive ? 'active' : ''}`}
                      aria-current={isActive ? 'page' : undefined}
                      onClick={() => setPage(id)}
                    >
                      <Icon size={16} strokeWidth={1.65} />
                      <span>{pages[id]}</span>
                      {id === 'products' && data.products.length ? (
                        <span className="nav-count">{data.products.length}</span>
                      ) : null}
                      {id === 'settings' && hasNewUpdate ? (
                        <span className="nav-count update">新版本</span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
        </div>
        <div className="sidebar-foot">
          {(() => {
            if (webDebug)
              return (
                <div className="sidebar-local">
                  <div className="local-status">{webDrafts ? '本机网页版' : '网页调试'}</div>
                  <p>图片和商品资料保存在本机</p>
                </div>
              );
            const bitReady = !!bitStatus?.available;
            const chromeCount = (bitStatus?.profiles || []).filter((p) => p.cdpSupported).length;
            const extReady = browserStatus?.state === 'ready';
            const anyReady = bitReady || extReady;
            return (
              <button
                type="button"
                className="sidebar-local"
                onClick={() => {
                  setPage('browsers');
                  void checkBrowser(false);
                }}
                title="点击打开比特浏览器管理与窗口绑定"
              >
                <div className="local-status">
                  <span
                    className={`breath ${
                      checkingBrowser
                        ? 'wait'
                        : anyReady
                          ? 'on'
                          : bitStatus || browserStatus
                            ? 'warn'
                            : 'off'
                    }`}
                    aria-hidden="true"
                  />
                  <span>
                    {checkingBrowser
                      ? '检测比特浏览器…'
                      : bitReady
                        ? '比特浏览器已连接'
                        : extReady
                          ? '扩展浏览器已连接'
                          : bitStatus || browserStatus
                            ? '比特浏览器（可选）'
                            : '本机工作空间'}
                  </span>
                  <ChevronRight size={14} strokeWidth={1.75} className="local-chevron" />
                </div>
                <p>
                  {bitReady
                    ? `免扩展直连 · ${chromeCount} 个 Chrome 窗口`
                    : '未启动 · 点击配置免扩展多店并发'}
                </p>
              </button>
            );
          })()}
        </div>
      </aside>
      <div className="shell">
        <header className="topbar">
          <span>
            工作空间 <ChevronRight size={14} strokeWidth={1.75} />{' '}
            {page === 'sandbox' ? (
              <>
                <button
                  type="button"
                  className="breadcrumb-link"
                  onClick={() => setPage('settings')}
                >
                  设置
                </button>{' '}
                <ChevronRight size={14} strokeWidth={1.75} /> <strong>{pages[page]}</strong>
              </>
            ) : (
              <strong>{pages[page]}</strong>
            )}
          </span>
          <div className="topbar-right">
            <button
              type="button"
              className={`topbar-copilot-btn ${copilotOpen ? 'active' : ''}`}
              onClick={() => setCopilotOpen((v) => !v)}
              aria-expanded={copilotOpen}
              title={
                webDrafts
                  ? '查看任务进度、待处理项和脚本（⌘/Ctrl + Shift + K）'
                  : '打开 AI 运营助手（排障 / 类目适配 / 导出专属模板）'
              }
            >
              <Sparkles size={14} strokeWidth={1.75} />
              {webDrafts ? '任务助手' : 'AI 助手'}
            </button>
            <span className="draft-mode">
              <Archive size={14} strokeWidth={1.75} />
              {webDrafts
                ? data.webDraftOnly !== false
                  ? '仅存草稿 · 不发布'
                  : '草稿 / 入仓 · 不开售'
                : webDebug
                  ? '网页调试 · 模拟上架'
                  : '草稿模式'}
            </span>
          </div>
        </header>
        {preparing && !progressOpen && !picking && (
          <div role="status" className="draft-preparing">
            <LoaderCircle size={15} className="spin" />
            正在准备或核对商品任务
          </div>
        )}
        {data.webDraftSyncError && !progressOpen && !picking && (
          <div role="alert" className="draft-sync-error">
            {data.webDraftSyncError}
          </div>
        )}
        <main
          onDragOver={(e) => {
            if (page !== 'products' || busy || loading || !!fatal) return;
            if (e.dataTransfer?.types?.includes('Files')) {
              e.preventDefault();
              if (!dragActive) setDragActive(true);
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragActive(false);
          }}
          onDrop={(e) => {
            if (!dragActive) return;
            e.preventDefault();
            setDragActive(false);
            if (webDebug) {
              if (page === 'products' && !busy && !loading && !fatal)
                void importWeb(droppedMaterialFiles(e.dataTransfer));
              return;
            }
            const dropped = Array.from(e.dataTransfer?.files || []);
            if (page === 'products' && !busy && !loading && !fatal && dropped.length)
              void importDropped(dropped);
          }}
        >
          <div hidden={page !== 'collection'}>
            {!loading && !fatal ? (
              <ShopCollection
                onAgentSettings={() => setAgentSettings(true)}
                shops={data.shops}
                products={data.products}
                onReview={(products) => {
                  setPendingAutoPickIds(products.map((p) => p.id));
                  setPending(products);
                }}
                disabled={running}
                onAdd={() => {
                  setNewShopPlatform('pdd');
                  setShopEditor('new');
                }}
                onLibraryChanged={refresh}
                onOpenLibrary={() => setPage('products')}
                onBrowserSetup={showBrowserSetup}
              />
            ) : null}
          </div>
          <div hidden={page !== 'ai-image'}>
            {!loading && !fatal && (studioVisited || page === 'ai-image') ? (
              <Suspense
                fallback={
                  <div role="status" className="loading">
                    正在打开生图工作台…
                  </div>
                }
              >
                <AiImageStudio
                  onMaterials={
                    busy || running
                      ? undefined
                      : () => {
                          setPage('products');
                          void importData('folder');
                        }
                  }
                  products={data.products}
                  onNotice={setNotice}
                  onCommitted={(res, extraCommittedCount) => {
                    acceptWorkspace(res.workspace);
                    const prefix =
                      extraCommittedCount && extraCommittedCount > 1
                        ? `已一次性写入 ${extraCommittedCount} 个平台的商品资料；`
                        : '';
                    if (res.issues.length === 0) {
                      setPendingAutoPickIds([]);
                      setSelected(new Set([res.product.id]));
                      setPickerIds([res.product.id]);
                      setNotice(`${prefix}商品「${res.product.code}」校验通过，请选择上架店铺`);
                    } else {
                      setPendingAutoPickIds([res.product.id]);
                      setPending([structuredClone(res.product)]);
                      setNotice(
                        `${prefix}图片与标题已写入「${res.product.code}」，补齐 ${res.issues.length} 项必填项即可自动进入选店上架`,
                      );
                    }
                  }}
                />
              </Suspense>
            ) : null}
          </div>
          {fatal ? (
            <div className="error-message" role="alert">
              {fatal}
              {webDebug && (
                <button
                  type="button"
                  className="button small"
                  disabled={loading}
                  onClick={async () => {
                    setLoading(true);
                    try {
                      await refresh();
                      setFatal('');
                    } catch (e) {
                      setFatal((e as Error).message);
                    } finally {
                      setLoading(false);
                    }
                  }}
                >
                  重新连接
                </button>
              )}
            </div>
          ) : null}
          {loading ? (
            <div className="loading">
              <LoaderCircle size={22} className="spin" />
              正在打开本机资料库…
            </div>
          ) : null}
          {page === 'products' ? (
            <>
              <div className="page-heading products-heading">
                <div>
                  <h1>商品资料</h1>
                  <p>导入、核对并保存商品，再选择目标店铺</p>
                </div>
                <div className="page-actions">
                  <button className="button ghost" onClick={() => setHelp(true)}>
                    <Download size={15} strokeWidth={1.75} />
                    模板下载
                  </button>
                  {data.products.length ? (
                    <>
                      <button
                        className="button"
                        disabled={busy || !!fatal || loading}
                        onClick={() => importData('folder')}
                      >
                        <FolderOpen size={16} strokeWidth={1.75} />
                        选择文件夹
                      </button>
                      <button
                        className="button primary"
                        disabled={busy || !!fatal || loading}
                        onClick={() => importData('excel')}
                      >
                        {busy ? (
                          <LoaderCircle size={16} strokeWidth={1.75} className="spin" />
                        ) : (
                          <Upload size={16} strokeWidth={1.75} />
                        )}
                        {busy ? '正在识别…' : '上传 Excel'}
                      </button>
                    </>
                  ) : null}
                </div>
              </div>
              {progress.tasks.length ? (
                <section className="execution-banner" aria-label="商品执行进度入口">
                  <div>
                    <strong>
                      {webSimulation
                        ? progress.finished
                          ? '模拟上架已完成'
                          : '模拟上架进度'
                        : progress.active
                          ? '商品正在执行'
                          : progress.finished
                            ? '本次任务已完成'
                            : '本次执行需要继续处理'}
                    </strong>
                    <p>
                      {progress.tasks[0].shopName} · {webSimulation ? '已模拟' : '已保存'}{' '}
                      {progress.completed} / {progress.tasks.length} 件
                      {progress.active ? ` · ${progress.active.phase || '正在执行'}` : ''}
                    </p>
                  </div>
                  <button className="button" onClick={() => setProgressOpen(true)}>
                    <ClipboardList size={16} strokeWidth={1.75} />
                    查看执行进度
                  </button>
                </section>
              ) : null}
              {materialProgress && (
                <div role="status" className="draft-review draft-review-head">
                  <span>{materialProgress}</span>
                  <button className="text-button" onClick={() => materialAbort.current?.abort()}>
                    取消导入
                  </button>
                </div>
              )}
              {!data.products.length ? (
                <div className="products-onboarding">
                  <ol className="steps">
                    {['导入资料', '确认识别结果', '保存商品资料', '选择店铺'].map((step, i) => (
                      <li key={step} className={i === (pending ? 1 : 0) ? 'current' : ''}>
                        <span>{i + 1}</span>
                        {step}
                        {i < 3 ? <div className="step-line" /> : null}
                      </li>
                    ))}
                  </ol>
                  <section
                    className={`import-panel ${busy ? 'busy' : ''}`}
                    aria-label="导入商品资料"
                  >
                    <div className="import-header">
                      <span className="import-symbol">
                        <Upload size={18} strokeWidth={1.75} />
                      </span>
                      <div>
                        <h2>第一件商品，从这里导入</h2>
                        <p>Excel 填商品资料，图片支持内嵌读取，也可在导入后批量补充</p>
                      </div>
                    </div>
                    <div className="import-options">
                      <button
                        className="import-option"
                        disabled={busy || !!fatal || loading}
                        onClick={() => importData('excel')}
                      >
                        <span className="file-symbol">
                          <FileSpreadsheet size={18} strokeWidth={1.75} />
                        </span>
                        <div>
                          <strong>上传 Excel</strong>
                          <span>读取单规格、多规格 .xlsx 与内嵌图片</span>
                        </div>
                        <ArrowRight size={16} strokeWidth={1.75} />
                      </button>
                      <button
                        className="import-option"
                        disabled={busy || !!fatal || loading}
                        onClick={() => importData('folder')}
                      >
                        <span className="file-symbol folder">
                          <FolderOpen size={18} strokeWidth={1.75} />
                        </span>
                        <div>
                          <strong>选择文件夹</strong>
                          <span>
                            {webDebug
                              ? '按商品整理主图、详情图、SKU 图及表格'
                              : '自动匹配表格、主图和详情图'}
                          </span>
                        </div>
                        <ArrowRight size={16} strokeWidth={1.75} />
                      </button>
                    </div>
                    <div className="import-bottom">
                      <span>
                        {busy ? (
                          <>
                            <LoaderCircle size={14} className="spin" />
                            正在识别资料，请稍候…
                          </>
                        ) : (
                          '还没有表格？按目标平台下载空白模板或填写示例'
                        )}
                      </span>
                      {downloadButtons}
                    </div>
                  </section>
                </div>
              ) : (
                <section className="library-card" aria-label="已保存商品">
                  <div className="library-toolbar">
                    <div className="filters" aria-label="商品筛选">
                      {[
                        ['all', '全部商品', data.products.length],
                        ['ready', '本机检查通过', readyCount],
                        ['incomplete', '待补充', data.products.length - readyCount],
                      ].map(([key, label, n]) => (
                        <button
                          key={key}
                          aria-pressed={filter === key}
                          className={filter === key ? 'active' : ''}
                          onClick={() => setFilter(String(key))}
                        >
                          {label}
                          <span>{n}</span>
                        </button>
                      ))}
                    </div>
                    <div className="library-toolbar-right">
                      <label className="search">
                        <Search size={16} strokeWidth={1.75} />
                        <input
                          aria-label="搜索商品"
                          placeholder="搜索商品名称或编码"
                          value={search}
                          onChange={(e) => setSearch(e.target.value)}
                        />
                        {search ? (
                          <button
                            className="icon-button small"
                            aria-label="清空搜索"
                            onClick={() => setSearch('')}
                          >
                            <X size={14} strokeWidth={1.75} />
                          </button>
                        ) : (
                          <kbd className="kbd-hint" aria-hidden="true">
                            Ctrl / ⌘ K
                          </kbd>
                        )}
                      </label>
                      <button
                        className={`button${shareMode ? ' active-toggle' : ''}`}
                        disabled={!!exportingId || !data.products.length}
                        aria-pressed={shareMode}
                        onClick={() => {
                          setShareMode(!shareMode);
                          setShareIds(new Set());
                        }}
                      >
                        <Download size={16} strokeWidth={1.75} />
                        {shareMode ? '退出批量导出' : '批量导出资料'}
                      </button>
                    </div>
                  </div>
                  {shareMode ? (
                    <div className="library-mode-bar">
                      批量导出模式：勾选要分享的商品（可跨页，最多 50 件），单件导出含图
                      Excel，多件打包为 ZIP
                    </div>
                  ) : null}
                  {rows.length ? (
                    <ProductTable
                      rows={rows}
                      catalog={catalog}
                      tasks={data.tasks}
                      checkedIds={checkedIds}
                      shareMode={shareMode}
                      exportingId={exportingId}
                      updatingPlatformId={updatingPlatformId}
                      running={running}
                      deleting={deleting}
                      toggle={toggle}
                      onRecent={(id) => openProgress([id])}
                      onPreview={setPreviewProduct}
                      onEdit={(p) => setPending([structuredClone(p)])}
                      onRemove={(p) => {
                        setDeleteError('');
                        setDeleteTarget([p]);
                      }}
                      onChangePlatform={changeProductPlatform}
                      onNotice={setNotice}
                      onExport={async (p) => {
                        setExportingId(p.id);
                        try {
                          if (await window.desktop.exportProduct(p))
                            setNotice('含图 Excel 已导出，可直接发给同事或导入其他电脑');
                        } catch (e) {
                          setNotice((e as Error).message);
                        } finally {
                          setExportingId('');
                        }
                      }}
                    />
                  ) : (
                    <div className="empty">
                      <span className="empty-symbol">
                        <Inbox size={28} strokeWidth={1.5} />
                      </span>
                      <h3>没有匹配的商品</h3>
                      <p>调整搜索关键词或筛选条件，查看已保存资料</p>
                    </div>
                  )}
                  {pageCount > 1 ? (
                    <div className="library-foot">
                      <span className="library-foot-meta">共 {visible.length} 件商品</span>
                      <div className="pagination">
                        <span>
                          第 {currentPage + 1} / {pageCount} 页
                        </span>
                        <button
                          className="icon-button"
                          aria-label="上一页"
                          disabled={!currentPage}
                          onClick={() => setListPage((p) => p - 1)}
                        >
                          <ChevronLeft size={16} strokeWidth={1.75} />
                        </button>
                        <button
                          className="icon-button"
                          aria-label="下一页"
                          disabled={currentPage === pageCount - 1}
                          onClick={() => setListPage((p) => p + 1)}
                        >
                          <ChevronRight size={16} strokeWidth={1.75} />
                        </button>
                      </div>
                    </div>
                  ) : null}
                </section>
              )}
              {selectionCount > 0 || shareMode ? (
                <div className={`batch-bar${selectionCount ? ' active' : ''}`}>
                  <div>
                    <strong>已选择 {selectionCount} 件商品</strong>
                    <span>
                      {shareMode
                        ? '一次最多 50 件，单件保存为含图 Excel，多件保存为 ZIP'
                        : webSimulation
                          ? '选择目标店铺，模拟上架流程'
                          : webDrafts
                            ? data.webDraftOnly !== false
                              ? '选店后预检，仅保存草稿'
                              : '选择目标店铺和保存方式，商品不会自动开售'
                            : '选择目标店铺，在已连接浏览器填写并保存草稿'}
                    </span>
                  </div>
                  <div className="batch-bar-actions">
                    {selectionCount > 0 ? (
                      <button
                        className="button"
                        onClick={() =>
                          shareMode ? setShareIds(new Set()) : setSelected(new Set())
                        }
                      >
                        清空选择
                      </button>
                    ) : null}
                    {!shareMode && selectionCount > 0 ? (
                      <button
                        type="button"
                        className="button batch-danger"
                        disabled={deleting}
                        onClick={() => {
                          const targets = data.products.filter((p) => selected.has(p.id));
                          if (targets.length) {
                            setDeleteError('');
                            setDeleteTarget(targets);
                          }
                        }}
                      >
                        <Trash2 size={15} strokeWidth={1.75} />
                        删除所选
                      </button>
                    ) : null}
                    {shareMode ? (
                      <button
                        className="button primary"
                        disabled={!shareIds.size || shareIds.size > 50 || !!exportingId}
                        onClick={() => void shareFiles()}
                      >
                        <Download size={16} strokeWidth={1.75} />
                        {exportingId === 'selection' ? '正在导出…' : '导出所选资料'}
                      </button>
                    ) : (
                      <button
                        className="button primary"
                        disabled={!chosen.length || !canLaunchAnotherShop}
                        onClick={() => setPickerIds(readySelection.map((p) => p.id))}
                      >
                        <Store size={16} strokeWidth={1.75} />
                        {running && canLaunchAnotherShop ? '再选店铺并发上新' : '选择店铺'}
                      </button>
                    )}
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
          {page === 'settings' && webDrafts && (
            <WebSettings
              data={data}
              onAgent={() => setAgentSettings(true)}
              agentOpen={agentSettings}
              onShops={() => setPage('shops')}
              onRecords={() => setPage('tasks')}
            />
          )}
          {page === 'settings' && !webDrafts ? (
            <Settings
              shops={data.shops}
              bitStatus={bitStatus}
              browserStatus={browserStatus}
              checkingBrowser={checkingBrowser}
              version={data.version}
              updateState={updateState}
              encryptionAvailable={data.encryptionAvailable}
              onCheckBrowser={() => void checkBrowser(false)}
              onManageBrowsers={() => setPage('browsers')}
              onBrowserSetup={showBrowserSetup}
              onAgentSettings={() => setAgentSettings(true)}
              onAiImageSettings={() => setAiImageSettingsOpen(true)}
              onOpenDiagnostic={(ctx) => setDiagnosticCtx(ctx || {})}
              onUpdates={showUpdates}
              onOpenSandbox={() => setPage('sandbox')}
              onDataFolder={() => {
                if (window.desktop)
                  void window.desktop
                    .showDataFolder()
                    .catch((e) => setNotice((e as Error).message));
              }}
            />
          ) : null}
          {page === 'sandbox' ? (
            <SandboxTest shops={data.shops} onBack={() => setPage('settings')} />
          ) : null}
          {(page === 'shops' && webDebug) || (page === 'browsers' && webDrafts) ? (
            <WebShopDirectory
              sessions={page === 'browsers'}
              autoMakeRoom={page === 'shops' ? data.autoMakeRoom : undefined}
              busy={running}
              onWorkspace={acceptWorkspace}
            />
          ) : null}
          {page === 'shops' && !webDebug ? (
            <ShopManagement
              shops={data.shops}
              selectedId={activeShopId}
              bitStatus={bitStatus}
              onSelect={setActiveShopId}
              onAdd={(platform) => {
                setNewShopPlatform(platform);
                setShopEditor('new');
              }}
              onEdit={setShopEditor}
              onLogin={setLoginShop}
              onManageBrowsers={() => setPage('browsers')}
              onBindBrowser={(shop) => {
                setQuickBindShop(shop);
                void checkBrowser(false);
              }}
              onOpenBrowser={async (shop) => {
                if (shop.browserProfile?.provider !== 'bitbrowser') return;
                try {
                  await window.desktop.bitbrowserOpen(
                    shop.browserProfile.profileId,
                    shop.browserProfile.apiUrl,
                  );
                  setNotice(
                    `已打开「${shop.name}」对应的比特窗口${shop.browserProfile.profileSeq ? ` #${shop.browserProfile.profileSeq}` : ''}`,
                  );
                  void checkBrowser(false, true);
                } catch (err) {
                  setNotice((err as Error).message || '打开比特浏览器窗口失败');
                }
              }}
              onRemove={async (shop) => {
                const next = await window.desktop.removeShop(shop.id);
                acceptWorkspace(next);
                // 删的正好是当前选中的店：挪到还剩下的第一家，别停在已删除的记录上。
                if (shop.id === activeShopId) setActiveShopId(next.shops[0]?.id ?? '');
                setNotice(`已删除店铺「${shop.name}」`);
              }}
              onWorkspaceUpdated={acceptWorkspace}
              onNotice={setNotice}
              disabled={!!fatal || loading || running}
            />
          ) : null}
          {page === 'browsers' && !webDrafts ? (
            <BitBrowserManager
              shops={data.shops}
              bitStatus={bitStatus}
              checking={checkingBrowser}
              disabled={!!fatal || loading || running}
              onRefresh={() => checkBrowser(false)}
              onBitStatusChanged={setBitStatus}
              onBindShopBrowser={async (shop: Shop, profile: ShopBrowserProfile | null) => {
                const next = await window.desktop.bindShopBrowser({
                  shopId: shop.id,
                  browserProfile: profile,
                });
                acceptWorkspace(next);
              }}
              onAddShop={(platform) => {
                setNewShopPlatform(platform);
                setShopEditor('new');
              }}
              onNotice={setNotice}
            />
          ) : null}
          {page === 'tasks' ? (
            <>
              <div className="page-heading">
                <div>
                  <h1>执行记录</h1>
                  <p>
                    {webDrafts
                      ? '查看每件商品的耗时、保存回执和待处理项。同店相同资料会自动防重。'
                      : '查看历史结果、失败原因和处理过程'}
                  </p>
                </div>
                <span className="count-pill">
                  {data.tasks.filter((t) => !t.clearedAt && taskIsHistory(t)).length} 条记录
                </span>
              </div>
              {webDrafts && data.webDraftReport ? (
                <DraftReview
                  plan={data.webDraftReport}
                  report={data.webDraftReport}
                  tasks={data.tasks.filter((t) => data.webDraftReport?.taskIds.includes(t.id))}
                  products={data.products}
                  onIssue={openDraftIssue}
                  busy={running}
                />
              ) : null}
              {data.tasks.length ? (
                <TaskRecords
                  data={data}
                  onWorkspace={acceptWorkspace}
                  onNotice={setNotice}
                  onOpenProgress={(id) =>
                    openProgress(progressIds.includes(id) ? progressIds : [id])
                  }
                />
              ) : (
                <div className="empty page-empty">
                  <span className="empty-symbol">
                    <ClipboardList size={28} strokeWidth={1.5} />
                  </span>
                  <h3>还没有执行记录</h3>
                  <p>保存商品资料、选择店铺后，历史结果会显示在这里</p>
                  <button className="text-button" onClick={() => setPage('products')}>
                    去导入商品 <ArrowRight size={14} strokeWidth={1.75} />
                  </button>
                </div>
              )}
            </>
          ) : null}
        </main>
        <footer className="statusbar">
          <span>
            <HardDrive size={14} strokeWidth={1.75} />
            {webDebug ? (
              webDrafts ? (
                '本机网页版 · 独立资料库'
              ) : (
                '网页调试 · 独立资料库'
              )
            ) : (
              <>
                本机资料库 <span className="status-divider">·</span> 桌面版 {data.version}
              </>
            )}
          </span>
          <span>
            {webDrafts
              ? data.webDraftOnly !== false
                ? '真实店铺 · 仅保存草稿，不入仓或发布'
                : '真实店铺 · 默认保存草稿，淘宝可入仓，京东可放入待售'
              : webDebug
                ? '店铺目录只读，上架仅模拟，不会提交到商家后台'
                : data.tasks.some((t) => t.agentDiagnosis?.status === 'running')
                  ? 'Agent 正在处理页面异常'
                  : running
                    ? '已连接浏览器执行中'
                    : (() => {
                        const labels = [
                          ...new Set(
                            data.shops
                              .filter(
                                (shop) =>
                                  platformMeta(shop.platform).enabled &&
                                  platformMeta(shop.platform).draftPublishing,
                              )
                              .map((shop) => platformMeta(shop.platform).label),
                          ),
                        ];
                        return labels.length
                          ? `保存到${labels.join('、')}后台草稿箱`
                          : '支持拼多多、淘宝、抖店和京东后台草稿';
                      })()}
          </span>
        </footer>
      </div>
      {webDrafts ? (
        copilotOpen && (
          <TaskAssistant
            data={data}
            disabled={loading || !!fatal || busy}
            onClose={() => setCopilotOpen(false)}
            onRefresh={refresh}
            onOpen={(ids) => {
              setCopilotOpen(false);
              openProgress(ids);
            }}
            onRecords={() => {
              setCopilotOpen(false);
              setPage('tasks');
            }}
            onAgent={() => {
              setCopilotOpen(false);
              setAgentSettings(true);
            }}
            onMaterials={() => {
              setCopilotOpen(false);
              setPage('products');
              void importData('folder');
            }}
          />
        )
      ) : (
        <AiCopilotDrawer
          open={copilotOpen}
          onClose={() => setCopilotOpen(false)}
          onOpenAgentSettings={() => setAgentSettings(true)}
          onOpenDiagnostic={(ctx) => setDiagnosticCtx(ctx)}
          onRetryTask={async (taskId) => {
            const next = await window.desktop.restartTask(taskId);
            setData(next);
            setPage('tasks');
          }}
          onCreateAndStartDraft={async (input) => {
            const res = await window.desktop.copilotCreateAndStartTask(input);
            setData(res.workspace);
            setPage('tasks');
          }}
          onNotice={setNotice}
        />
      )}
      {loginShop ? (
        <ShopLogin
          shop={loginShop}
          onClose={() => setLoginShop(null)}
          onEdit={() => {
            setShopEditor(loginShop);
            setLoginShop(null);
          }}
          onBrowserSetup={showBrowserSetup}
          onVerified={() => void refresh()}
        />
      ) : null}
      {agentSettings ? <AgentSettings onClose={() => setAgentSettings(false)} /> : null}
      {diagnosticCtx ? (
        <DiagnosticReportModal
          taskId={diagnosticCtx.taskId}
          platform={diagnosticCtx.platform}
          categoryPath={diagnosticCtx.categoryPath}
          onClose={() => setDiagnosticCtx(null)}
        />
      ) : null}
      {aiImageSettingsOpen ? (
        <AiImageProviderModal onClose={() => setAiImageSettingsOpen(false)} />
      ) : null}
      {envNotice ? (
        <EnvCheckDialog
          report={envNotice}
          onClose={() => setEnvNotice(null)}
          onBrowserSetup={() => {
            setEnvNotice(null);
            showBrowserSetup();
          }}
        />
      ) : null}
      {notice ? (
        <div className="toast" role="status">
          <CircleHelp size={16} />
          <span>{notice}</span>
          <button aria-label="关闭提示" className="icon-button small" onClick={() => setNotice('')}>
            <X size={14} />
          </button>
        </div>
      ) : null}
      {pending ? (
        <Recognition
          initial={pending}
          existing={data.products}
          shops={data.shops}
          onClose={() => {
            setPending(null);
            setPendingAutoPickIds([]);
          }}
          onSaved={async (saved) => {
            const latest = await window.desktop.load();
            acceptWorkspace(latest);
            setPending(null);
            if (pickerIds) {
              // 编辑冲突时只有明确选择更新另一条资料才会更换商品 ID。
              const edited = new Set(pending.map((p) => p.id));
              const updated = [
                ...new Set(
                  pickerIds.flatMap((id) => (edited.has(id) ? saved.map((p) => p.id) : [id])),
                ),
              ];
              setPickerIds(updated);
              setSelected(new Set(updated));
              setPendingAutoPickIds([]);
              return;
            }
            const autoIds = pendingAutoPickIds.length ? saved.map((p) => p.id) : [];
            setPendingAutoPickIds([]);
            const readyAutoIds = autoIds.filter((id) => {
              const p = latest.products.find((item) => item.id === id);
              return p && problems(p, undefined, webDrafts, true).length === 0;
            });
            setPage('products');
            if (readyAutoIds.length && (webDrafts || readyAutoIds.length === autoIds.length)) {
              setShareMode(false);
              setSelected(new Set(readyAutoIds));
              setPickerIds(readyAutoIds);
              setNotice(
                '已保存资料，可选店处理 ' +
                  readyAutoIds.length +
                  ' 件' +
                  (readyAutoIds.length < autoIds.length
                    ? '，另有 ' + (autoIds.length - readyAutoIds.length) + ' 件待补充'
                    : ''),
              );
            } else {
              setNotice(
                autoIds.length ? '商品资料已保存，请补齐待处理项后选择店铺' : '商品资料已保存',
              );
            }
          }}
        />
      ) : null}
      {shopEditor ? (
        <ShopEditor
          initial={shopEditor === 'new' ? undefined : shopEditor}
          shops={data.shops}
          platform={shopEditor === 'new' ? newShopPlatform : undefined}
          encryptionAvailable={data.encryptionAvailable}
          onClose={() => setShopEditor(null)}
          onSaved={async (shopId) => {
            await refresh();
            setActiveShopId(shopId);
            setNotice('店铺登录信息已保存');
          }}
        />
      ) : null}
      {quickBindShop ? (
        <BitBrowserPickerModal
          title={`为「${quickBindShop.name}」选择浏览器编号`}
          shopName={quickBindShop.name}
          shopAccount={quickBindShop.account}
          platform={normalizePlatform(quickBindShop.platform)}
          currentProfileId={
            quickBindShop.browserProfile?.provider === 'bitbrowser'
              ? quickBindShop.browserProfile.profileId
              : undefined
          }
          shops={data.shops}
          excludeShopId={quickBindShop.id}
          profiles={bitStatus?.profiles || []}
          available={Boolean(bitStatus?.available)}
          loading={checkingBrowser}
          errorMessage={bitStatus?.message}
          onRefresh={() => checkBrowser(false)}
          onConfirm={async (profile) => {
            const next = await window.desktop.bindShopBrowser({
              shopId: quickBindShop.id,
              browserProfile: {
                provider: 'bitbrowser',
                profileId: profile.id,
                profileSeq: profile.seq,
                profileName: profile.name,
              },
            });
            acceptWorkspace(next);
            setNotice(
              `已将「${quickBindShop.name}」绑定到 Bit #${profile.seq}（${profile.name || '未命名窗口'}）`,
            );
            setQuickBindShop(null);
          }}
          onClose={() => setQuickBindShop(null)}
        />
      ) : null}
      {materials && (
        <MaterialReview
          set={materials}
          library={data.products}
          onClose={() => setMaterials(null)}
          onReview={(items) => {
            setMaterials(null);
            setPendingAutoPickIds(items.map((p) => p.id));
            setPending(items);
          }}
          onExisting={(items) => {
            setMaterials(null);
            setShareMode(false);
            setSelected(new Set(items.map((p) => p.id)));
            setPickerIds(items.map((p) => p.id));
          }}
        />
      )}
      {picking ? (
        <ShopPicker
          products={chosen}
          syncError={data.webDraftSyncError}
          running={webDrafts && running}
          suspended={!!pending || !!archived}
          draftOnly={data.webDraftOnly}
          autoMakeRoom={data.autoMakeRoom}
          onIssue={openDraftIssue}
          hasWaitingProducts={chosen.some((p) => isJdProduct(p) && p.jd?.shelfTime === '放入待售')}
          targetPlatform={
            chosen.length &&
            chosen.every(
              (p) =>
                (webDrafts || isLinkProduct(p) || isJdProduct(p)) &&
                linkTarget(p) === linkTarget(chosen[0]),
            )
              ? linkTarget(chosen[0])
              : undefined
          }
          shops={data.shops}
          count={chosen.length}
          bitStatus={bitStatus}
          checkingBrowser={checkingBrowser}
          onRefreshBrowser={() => checkBrowser(false)}
          encryptionAvailable={data.encryptionAvailable}
          onShopSaved={async (shopId) => {
            await refresh();
            setActiveShopId(shopId);
            setNotice('店铺已保存并选中');
          }}
          onClose={() => setPickerIds(null)}
          onPrepared={startProducts}
        />
      ) : null}
      {archived && (
        <ArchivedRecord
          task={archived}
          disabled={running}
          onClose={() => setArchivedId('')}
          onRestore={(workspace) => {
            acceptWorkspace(workspace);
            setArchivedId('');
            setPickerIds(null);
            openProgress([archived.id]);
          }}
        />
      )}
      {progressOpen ? (
        <TaskProgress
          data={data}
          ids={progressIds}
          onClose={() => setProgressOpen(false)}
          onWorkspace={acceptWorkspace}
          onNotice={setNotice}
          onEditProduct={(p) => {
            setProgressOpen(false);
            setPending([structuredClone(p)]);
          }}
          onConfigureAgent={() => {
            setProgressOpen(false);
            setAgentSettings(true);
          }}
          onBrowserSetup={showBrowserSetup}
        />
      ) : null}
      {browserSetup ? (
        <BrowserSetup
          status={browserStatus}
          checking={checkingBrowser}
          onCheck={() => checkBrowser()}
          onClose={() => setBrowserSetup(false)}
        />
      ) : null}
      {updatesOpen ? (
        <AppUpdates
          state={updateState}
          onState={setUpdateState}
          onClose={() => setUpdatesOpen(false)}
        />
      ) : null}
      {help ? <TemplateDownload onClose={() => setHelp(false)} actions={downloadButtons} /> : null}
      {dragActive ? (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-overlay-card">
            <Upload size={26} strokeWidth={1.65} />
            <strong>松开鼠标直接导入商品资料</strong>
            <span>支持拖入单份/多份 .xlsx 表格，或整个商品资料文件夹</span>
          </div>
        </div>
      ) : null}
      {previewProduct ? (
        <div
          className="product-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="商品大图预览"
          onClick={() => setPreviewProduct(null)}
        >
          <div className="product-lightbox-card" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="icon-button product-lightbox-close"
              aria-label="关闭大图预览"
              onClick={() => setPreviewProduct(null)}
            >
              <X size={16} strokeWidth={1.75} />
            </button>
            <div className="product-lightbox-media">
              {previewProduct.images[previewProduct.main[0]] ? (
                <img
                  src={previewProduct.images[previewProduct.main[0]].url}
                  alt={previewProduct.title}
                />
              ) : null}
            </div>
            <div className="product-lightbox-foot">
              <div className="product-lightbox-info">
                <strong>{previewProduct.title || '商品标题待补充'}</strong>
                <span>
                  <code>{previewProduct.code}</code> · {lowestPrice(previewProduct)} ·{' '}
                  {previewProduct.skus.length} 个规格 · {previewProduct.main.length} 张主图
                </span>
              </div>
              <button
                type="button"
                className="button primary"
                onClick={() => {
                  const targetProd = previewProduct;
                  setPreviewProduct(null);
                  setPending([structuredClone(targetProd)]);
                }}
              >
                编辑资料
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {deleteTarget?.length ? (
        <Modal
          title={
            deleteTarget.length === 1 ? '删除商品资料' : `删除 ${deleteTarget.length} 件商品资料`
          }
          subtitle="此操作仅移除本机商品库记录，不影响商家后台草稿与历史执行记录"
          role="alertdialog"
          busy={deleting}
          onClose={() => {
            if (!deleting) {
              setDeleteTarget(null);
              setDeleteError('');
            }
          }}
          footer={
            <>
              <span className="footer-note">删除后不可撤销，历史执行记录会保留</span>
              <div className="button-group">
                <button
                  type="button"
                  className="button"
                  disabled={deleting}
                  onClick={() => {
                    setDeleteTarget(null);
                    setDeleteError('');
                  }}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="button danger-primary"
                  disabled={deleting}
                  onClick={() => void confirmDeleteProducts()}
                >
                  <Trash2 size={14} strokeWidth={1.75} />
                  {deleting ? '正在删除…' : '确认删除'}
                </button>
              </div>
            </>
          }
        >
          <div className="modal-body confirm-delete-body">
            <div className="confirm-delete-banner">
              <span className="confirm-delete-icon" aria-hidden="true">
                <Trash2 size={18} strokeWidth={1.75} />
              </span>
              <div>
                {deleteTarget.length === 1 ? (
                  <>
                    <strong>确认删除「{deleteTarget[0].title || '未命名商品'}」？</strong>
                    <p>
                      商品编码 <code>{deleteTarget[0].code}</code>（{deleteTarget[0].skus.length}{' '}
                      个规格）将从本机商品库移除。
                    </p>
                  </>
                ) : (
                  <>
                    <strong>确认删除所选的 {deleteTarget.length} 件商品资料？</strong>
                    <p>
                      包含：
                      {deleteTarget
                        .slice(0, 3)
                        .map((p) => p.title || p.code)
                        .join('、')}
                      {deleteTarget.length > 3 ? ` 等 ${deleteTarget.length} 件商品` : ''}
                      。移除后无法恢复。
                    </p>
                  </>
                )}
              </div>
            </div>
            {deleteError ? <p className="env-check-error">{deleteError}</p> : null}
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
