# v0.1.26 发布验收

- 发布日期：2026-12-06（Asia/Shanghai）
- GitHub Release：[v0.1.26](https://github.com/Dingh0208/deepstay/releases/tag/v0.1.26)
- 发布提交：`d67d31ece3d80a74d0b98add925dc999f9d15ab6`
- Android `versionCode`：27
- GitHub Actions：[Android Release run 47617892935](https://github.com/Dingh0208/deepstay/actions/runs/47617892935)，build 与 publish job 均成功

## 验证

- `pnpm test`：58 个回归套件通过
- `pnpm type`：通过
- `pnpm lint`：通过
- Web 生产资源构建及 Capacitor 同步：通过
- Android release 工作流运行 Gradle release 单测，并核验 APK 包名、版本及正式签名
- 本机未配置 Android SDK，未在本机执行 Android APK 构建；使用 CI 的签名构建产物发布

## 发布产物

- APK：`deepstay-0.1.26.apk`，20,342,593 bytes
- SHA-256：`71226e1f60a69de2068ba3aa1b262158f3800db5cdb9598aa2ba5058e56a6d97`
- GitHub Release 附件：[APK](https://github.com/Dingh0208/deepstay/releases/download/v0.1.26/deepstay-0.1.26.apk)、[SHA256SUMS.txt](https://github.com/Dingh0208/deepstay/releases/download/v0.1.26/SHA256SUMS.txt)、[latest.json](https://github.com/Dingh0208/deepstay/releases/download/v0.1.26/latest.json)
- 国内更新清单：[latest.json](https://ds.herohao.top/updates/latest.json)，版本为 `0.1.26`、`versionCode` 为 27；APK 地址为 `https://ds.herohao.top/updates/deepstay-0.1.26-71226e1f60a69de2068ba3aa1b262158f3800db5cdb9598aa2ba5058e56a6d97.apk`。
- 国内 APK 完整下载大小及 SHA-256 与 GitHub Release APK 一致；国内清单与 Release 附带清单字节一致。

本次修复旧版 Android WebView 上发送消息的兼容性，并补齐相关图片重试和语音通话回归。未执行实体 Android 设备上的覆盖安装及真实模型 API 验收。
