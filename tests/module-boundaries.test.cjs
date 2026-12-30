const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const ts = require('typescript');

// 只检查静态运行时依赖。类型引用和按需加载不会造成模块初始化顺序问题。
function runtimeImports() {
  const files = ['src', 'electron'].flatMap((base) =>
    fs
      .readdirSync(base, { recursive: true })
      .filter((name) => /\.tsx?$/.test(name) && !name.endsWith('.d.ts'))
      .map((name) => path.join(base, name)),
  );
  const graph = new Map(files.map((name) => [name, []]));
  for (const file of files) {
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
    for (const node of source.statements) {
      if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
      const specifier = node.moduleSpecifier?.text;
      if (!specifier?.startsWith('.') || node.isTypeOnly || node.importClause?.isTypeOnly) continue;
      const bindings = node.importClause?.namedBindings ?? node.exportClause;
      if (
        !node.importClause?.name &&
        bindings?.elements?.length &&
        bindings.elements.every((b) => b.isTypeOnly)
      )
        continue;
      const base = path.join(path.dirname(file), specifier);
      const target = [
        base + '.ts',
        base + '.tsx',
        path.join(base, 'index.ts'),
        path.join(base, 'index.tsx'),
      ].find((k) => graph.has(k));
      if (target) graph.get(file).push(target);
    }
  }
  return graph;
}
const graph = runtimeImports();
test('运行时模块没有循环引用，避免工具组件经业务页面反向加载自己', () => {
  const done = new Set();
  const visiting = [];
  function visit(file) {
    if (done.has(file)) return;
    const index = visiting.indexOf(file);
    if (index !== -1) assert.fail([...visiting.slice(index), file].join(' → '));
    visiting.push(file);
    graph.get(file).forEach(visit);
    visiting.pop();
    done.add(file);
  }
  for (const file of graph.keys()) visit(file);
});
test('渲染端不加载 Electron 源码，主进程不依赖 React 组件', () => {
  for (const [file, imports] of graph) {
    for (const target of imports) {
      if (file.startsWith('src' + path.sep))
        assert(!target.startsWith('electron' + path.sep), file + ' → ' + target);
      if (file.startsWith('electron' + path.sep))
        assert(!target.endsWith('.tsx'), file + ' → ' + target);
    }
  }
});

test('网页启动和真实页面分开，页面只依赖本地接口，不载入演示数据实现', () => {
  for (const [file, imports] of graph) {
    if (file === path.join('src', 'main.tsx')) continue;
    assert(
      !imports.includes(path.join('src', 'web', 'dev-browser-shim.ts')),
      file + ' 直接引用了演示实现',
    );
  }
});
test('草稿预检只读取资料，不向执行器和登录窗口发请求', () => {
  const plan = path.join('electron', 'web', 'draft-plan.ts');
  assert(graph.has(plan), '将预检与执行入口分开');
  const blocked = [
    'task-runner',
    'agent-service',
    'order-collector',
    'web-drafts',
    'main',
    'platforms/registry',
  ].map((entry) => path.join('electron', entry + '.ts'));
  for (const target of graph.get(plan)) assert(!blocked.includes(target), plan + ' → ' + target);
});
