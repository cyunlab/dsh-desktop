# 第三方 Client 插件示例

此目录可复制到仓库外，执行 `npm install && npm run build`。它只依赖公开的 Cordis 开发类型、TypeScript 和 esbuild，不安装私有 Desktop 包。完整公共声明已经包含在 `src/desktop-contract-v1.d.ts`。

Host 入口为空；Client 入口通过可选 Cordis 子作用域读取 `ctx.desktop`。示例提供 `ctx.desktopIconExample` 便于开发验收：`appIcon.setImage(file)` 导入 PNG/JPEG，`reset()` 恢复默认，`retryApply()` 重试已保存选择，`snapshot()` 返回最近状态。实际插件可把这些方法和状态作为 props 交给自己的 slots 组件。

将构建后的本地包安装到开发用 DSH profile，再在 composition 中使用 `name: 'dsh-desktop-app-icon-example'`；正常 Client loader 会通过包元数据加载 `./client`。必须使用可由 profile 解析的包名，直接写 Host 入口的文件 URL 不会进入 DSH Client 插件图。缺少 Desktop 提供者时，示例外层仍能激活；它不会自行安装提供者或创建 Tauri 连接。

此包仅为开发示例和验收 fixture，不进入 Desktop Runtime closure，也不提供产品设置界面。
