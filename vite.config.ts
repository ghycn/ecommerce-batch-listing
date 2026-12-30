import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    rollupOptions: {
      output: {
        // 工作台升级时复用稳定的 React 运行库，Excel 解析仍按需加载。
        manualChunks(id) {
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react-runtime';
        },
      },
    },
  },
  server: { host: '127.0.0.1', port: 5178, strictPort: true },
});
