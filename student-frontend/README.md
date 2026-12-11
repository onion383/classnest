# 班集 · 前端

Vue 3 + Vite 应用。构建入口见 [`vite.config.js`](./vite.config.js)：`index.html`（主窗口）、`widget.html`（工具箱浮窗）、`desktop-widget.html`（桌面小组件）、`migration.html` / `setup.html`（迁移与引导）。

## 启动

- 装依赖：根目录 `npm install`、`student-backend` 依赖按根脚本准备。
- 主线（Vue 3.5）：`npm run dev`；带 Electron：`npm run electron:dev`；打包：`npm run build`。
- Vue 3.6 预览通道：先 `npm run setup:vue36`，再 `npm run dev:new`；构建 `npm run build:new`。

目录职责与规则见 [`doc/development/frontend/README.md`](../doc/development/frontend/README.md)。
