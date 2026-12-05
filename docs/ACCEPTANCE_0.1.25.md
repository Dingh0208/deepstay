# v0.1.25 发布验收

- 发布日期：2026-12-06（Asia/Shanghai）
- GitHub Release：[v0.1.25](https://github.com/Dingh0208/deepstay/releases/tag/v0.1.25)
- 发布提交：`a770ab8aecb796552a0ce426a6fc331763d4bd33`
- Android `versionCode`：26
- GitHub Actions：[Android Release run 47541717618](https://github.com/Dingh0208/deepstay/actions/runs/47541717618)，build 与 publish job 均成功

## 本地验证

- `pnpm test`：58 个回归套件通过
- `pnpm type`：通过
- `pnpm lint`：通过，0 warnings / 0 errors
- `pnpm build`：通过
- `git -c core.whitespace=cr-at-eol diff --check`：通过
- Web 预览保留在 `http://localhost:8090/`，供继续手动测试。

## 发布产物

- APK：`deepstay-0.1.25.apk`，20,342,589 bytes
- SHA-256：`faf70a83706c92f7bc51c87c8a9e4ebbfd9a912562532bd18b273a548d6d3469`
- Android release workflow 已运行 Gradle release 单测，并验证包名、版本及正式签名。
- 国内更新清单：[latest.json](https://ds.herohao.top/updates/latest.json)，版本为 `0.1.25`、`versionCode` 为 26；APK 地址为 `https://ds.herohao.top/updates/deepstay-0.1.25-faf70a83706c92f7bc51c87c8a9e4ebbfd9a912562532bd18b273a548d6d3469.apk`。
- GitHub Release APK 摘要、国内清单 SHA-256 与内容寻址文件名一致。发布工作流完成国内 APK 完整下载校验后才切换清单。

未执行实体 Android 设备的覆盖安装、第三方服务商真实 API 调用或 Android WebView 长按文字选择手势验收；第三方附件、预设路由、上下文记忆与压缩、持久化及背景透明度的回归使用本地合成数据和模拟网络，不产生真实模型请求。
