import { resolve } from 'path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Electron 渲染进程使用 file:// 加载，base 必须为相对路径；
// preserveSymlinks 避免 Windows 受限环境下 realpathSync.native 报错
export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    preserveSymlinks: true,
  },
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        floating: resolve(__dirname, 'floating.html'),
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
})
