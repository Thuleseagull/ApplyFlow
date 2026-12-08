# JobPilot

JobPilot 是一个 Windows 桌面求职助手。它在应用内打开 BOSS 直聘，根据岗位名、城市、薪资和公司筛选职位，并在本地保存投递记录。首次启动时默认开启干跑模式，可以预览筛选结果。

## 本地开发

使用 Windows x64 与 Node.js 22.12 或更新版本。在项目根目录运行以下命令。

```sh
npm ci
npm start
```

`npm start` 首次运行时需要联网下载 Electron。开发版的投递设置和历史记录位于项目的 `data/`，网页会话保存在 Windows 的 `%APPDATA%\JobPilot-dev`。

## 测试与打包

```sh
npm test
npm run pack -- --x64
```

测试使用本地模拟页面。Windows 目录包默认不做代码签名，生成在 `dist/win-unpacked/`，双击其中的 `JobPilot.exe` 即可运行。

## 源码结构

- `main.js` 管理窗口、网页会话和本地数据。
- `preload.js` 提供界面调用的 Electron 接口。
- `renderer/` 包含界面、筛选规则和投递流程。
- `test/` 包含薪资识别和干跑流程测试。
