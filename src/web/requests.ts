// 网页只请求当前本机服务。接口明确拒绝的操作与没有收到回包分开处理。
export class WebActionError extends Error {}

export async function readWebResponse<T>(response: Response): Promise<T> {
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text, (key, value) =>
      key === 'url' && typeof value === 'string'
        ? value.replace(/^media:\/\/asset\/([a-f0-9]{64})$/, '/__goods/asset/$1')
        : value,
    );
  } catch {
    throw Error('无法读取商品运营台响应（HTTP ' + response.status + '），请检查本机服务连接');
  }
  if (!response.ok) {
    const message =
      typeof body?.error === 'string' && body.error
        ? body.error
        : '商品运营台请求失败（HTTP ' + response.status + '）';
    if (response.status >= 400 && response.status < 500) throw new WebActionError(message);
    throw Error(message);
  }
  return body as T;
}

export async function webRequest<T>(
  operation: string,
  data?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch('/__goods/' + operation, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data ?? null),
      signal: signal ?? (operation === 'draft-status' ? AbortSignal.timeout(8000) : undefined),
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw Error('暂时无法连接商品运营台，请检查本机服务');
  }
  return readWebResponse<T>(response);
}

export async function downloadWebFile(
  operation: 'export-template' | 'export-product' | 'export-selected',
  data: unknown,
) {
  const response = await fetch('/__goods/' + operation, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    redirect: 'error',
  });
  if (!response.ok) await readWebResponse(response);
  const name = response.headers.get('Content-Disposition')?.split("filename*=UTF-8''")[1];
  if (!name) throw Error('未收到有效的下载文件');
  const link = document.createElement('a');
  link.download = decodeURIComponent(name);
  link.href = URL.createObjectURL(await response.blob());
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  }
  return link.download;
}
