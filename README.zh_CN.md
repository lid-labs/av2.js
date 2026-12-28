<h1>
  <img src="docs/assets/header.png" alt="av2.js — 在没有原生支持的浏览器中播放 AV2" width="100%">
</h1>

##### [English](./README.md) | 简体中文

[![Star on GitHub](https://img.shields.io/github/stars/lid-labs/av2.js?style=for-the-badge&logo=github&label=Star%20on%20GitHub&color=38bdf8)](https://github.com/lid-labs/av2.js)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=for-the-badge)](LICENSE)

**在没有 AV2 解码器的浏览器中播放 AV2 视频。无需浏览器插件，服务器端无需二次编码。**

av2.js 将 VideoLAN 的 AV2 解码器 [dav2d](https://code.videolan.org/videolan/dav2d) 编译为
WebAssembly，并配有手写的 SIMD128 内核；在 Web Worker 中用 WebCodecs 把每个分片重新编码为
H.264，再通过 [Shaka Player](https://github.com/shaka-project/shaka-player) 的 transmuxer
交给 Media Source Extensions。这样，带有 `av02` 轨道的 DASH 流就能在普通的 `<video>` 元素中播放。

**在 Mac M4 Pro 的 Chrome 中，1080p 全链路最高可达 104 fps，在 iPhone 16 上为 47 fps**；
解码器在 8 条测试流上与 AVM 参考解码器逐位一致（bit-exact）——
见[性能](#性能)与[验证](#验证)。

思路与同一作者的 [hevc.js](https://github.com/lid-labs/hevc.js) 相同，这次用于 AV2。

**状态：v0.1.0**，首个版本：`npm install @av2js/shaka-plugin @av2js/core shaka-player`。
[在线演示](https://lid-labs.github.io/av2.js/)可直接在浏览器中运行；后续计划见[路线图](ROADMAP.md)。

> 本文档译自英文版 [README.md](./README.md)；如有出入，以英文版为准。

## 适用范围

| 支持 | 不支持 |
|---|---|
| 以分片 MP4 封装、带 `av02` 轨道的 DASH | 音视频复用在同一 representation 中 |
| 显示尺寸为偶数的 8 位 4:2:0 流 | 10 位流及其他色度格式（以类型化错误 `Av2Error` 拒绝） |
| Shaka Player 5.3 及以上 | 其他播放器 |
| 跳转、切换 representation、整部影片 | Shaka 的 `mediaSource.transmuxWorkerUrl` |

## 在 Shaka Player 中快速上手

```js
import shaka from "shaka-player";
import { registerAv2Transmuxer } from "@av2js/shaka-plugin";

registerAv2Transmuxer(shaka, {
  // @av2js/core 的 dist/transcode-worker.js，由你的应用提供
  workerUrl: new URL("/av2js/dist/transcode-worker.js", location.href),
});

const player = new shaka.Player();
await player.attach(document.querySelector("video"));
await player.load("https://example.com/av2/manifest.mpd");
```

请把 `@av2js/core` 的 `dist/` 与 `wasm/` 两个目录并排提供：worker 会从自身目录旁的
`../wasm/` 加载解码器。

```bash
mkdir -p public/av2js
cp -r node_modules/@av2js/core/dist node_modules/@av2js/core/wasm public/av2js/
```

选项与错误说明见 [`@av2js/shaka-plugin`](packages/shaka-plugin) 的 README。

## 工作原理

```
AV2 分片 (fMP4) → 解封装 → dav2d (WebAssembly) → I420 帧 → WebCodecs H.264 编码器 → fMP4 → MSE
```

1. Shaka Player 询问插件能否把 `av02` 转成浏览器可播放的格式；插件以一个 H.264 编解码器字符串作答。
2. 每个 AV2 分片被送入 Web Worker，在其中解封装并由 dav2d 解码。
3. 解码出的帧由浏览器自带的编码器（WebCodecs）重新编码为 H.264。
4. Worker 返回时间戳相同的 H.264 分片；Shaka 把它追加到 `SourceBuffer`，如同由服务器发送。

代价：开始播放前必须先转码第一个分片（在 iPhone 16 上实测 250 至 670 毫秒），并且画面会在浏览器中经过第二次快速编码。

## 浏览器要求

| 需要 | 原因 | 缺少时 |
|---|---|---|
| WebCodecs H.264 编码器（`VideoEncoder`） | 重新编码解码后的帧 | 无法播放 |
| WebAssembly SIMD | 两个解码器二进制都以此构建 | 不支持 |
| 跨源隔离（COOP 与 COEP 响应头） | 多线程（`SharedArrayBuffer`） | 使用单线程解码器 |

测试套件在 Playwright 的 Chromium、Firefox 和 WebKit 中运行 Shaka 演示；下面的数据是在 Mac 上的
Chrome、Firefox、Safari 以及 iPhone 16 上的 Chrome（与所有 iOS 浏览器一样使用 WebKit 引擎）中手动测得的。

## 性能

全链路（解码加编码）每秒帧数，4 线程，2026 年 12 月在 8 位短测试流上测得：

| 流 | Chrome，Mac M4 Pro | Firefox，Mac | Safari，Mac | Chrome iOS，iPhone 16 |
|---|---:|---:|---:|---:|
| PedestrianArea，1080p | 104.5 | 63.7 | 99.7 | 46.6 |
| CrowdRun，1080p（源为 50 fps） | 69.4 | 44.4 | 65.5 | 28.0 |
| Johnny，720p | 200.2 | 152.5 | 182.2 | 129.7 |

单线程 WebAssembly 二进制 gzip 后为 399 kB。方法、条件以及被排除的测量见
[`docs/transcode.md`](docs/transcode.md)。

## 验证

- **与参考解码器逐位一致。** 8 条测试流解码出的帧，其哈希与 AVM 参考软件的解码器 avmdec
  相同，两个二进制以及逐分片解码时均如此：[`docs/core-js.md`](docs/core-js.md)。
- **一整部影片。** 12 分钟的 Tears of Steel（17,616 帧，800p）在 iPhone 的 Safari 中从本地服务器
  完整播放，没有丢帧：[`docs/memory.md`](docs/memory.md)。
- **每次修改解码器都遵循的规则。** 使哈希发生变化的修改就是缺陷；`scripts/build_core_wasm.sh`
  将内核与 dav2d 的 C 代码比对（GDF 除外，由哈希覆盖），并将哈希与 avmdec 比对。
  该脚本需手动运行：持续集成只运行单元测试。

## 软件包

| 软件包 | 说明 |
|---|---|
| [`@av2js/core`](packages/core) | AV2 解码器（WebAssembly）、`av02` 轨道的分片 MP4 解封装器、AV2 → H.264 分片转码器及其 worker |
| [`@av2js/shaka-plugin`](packages/shaka-plugin) | 基于 core 的 Shaka Player transmuxer |

```
packages/core/          解码器 API、解封装器、转码器、worker、两个 .wasm 二进制
packages/shaka-plugin/  Shaka Player transmuxer
src/dav2d/              dav2d，含 SIMD128 内核
src/av2js/              编译为 WebAssembly 的 C API
demo/                   由浏览器测试驱动的测试页面
site/                   https://av2js.dev 的源文件
scripts/, tests/        构建与测试；工具在 Docker 中运行
docs/                   设计说明与带日期的测量结果
```

## 开发

宿主机上不安装任何东西：工具都在 Docker 镜像中运行（脚本还会调用宿主机的 `python3`）。

```bash
docker build -t av2-node -f docker/node.Dockerfile docker
scripts/test_core_js.sh        # core 的类型检查、单元与端到端测试、构建、tarball
scripts/test_shaka_plugin.sh   # 插件，同上
scripts/test_shaka_browser.sh  # 在 Chromium、Firefox 和 WebKit 中运行 Shaka 演示
```

`pnpm install && pnpm -C packages/core build && pnpm test` 在已纳入版本控制的 fixtures
上运行单元测试，与持续集成相同。上面的脚本还会运行端到端测试，它们需要 `work/` 下的 AV2 流：
[`docs/core-js.md`](docs/core-js.md)（“Reproduce”）用 AVM 参考编码器重建这些流，约需一小时。
Tears of Steel 演示流目前还无法仅凭本仓库重建（[`docs/content.md`](docs/content.md)）。

[CONTRIBUTING.md](CONTRIBUTING.md) 说明环境搭建、测试与 pull request 流程；
[SECURITY.md](SECURITY.md) 说明如何报告漏洞；
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) 适用于所有交流。

## 许可与专利

MIT，见 [LICENSE](LICENSE)。dav2d 实现了开放媒体联盟（Alliance for Open Media）的 AV2 格式，
受 AOM Patent License 1.0 约束，其文本见 [PATENTS](PATENTS)。第三方代码
（dav2d、Emscripten 与 musl、mp4box.js）列于
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
