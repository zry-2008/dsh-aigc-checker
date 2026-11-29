# AI 文风检测（dsh-aigc-checker）

DeepSeek Harness 插件：把一段中文文本粘进面板，用**双引擎**判断它像不像 AI 直出，并给出具体到句的修改建议。

- **启发式统计引擎**（浏览器内，零依赖）：十项分项——句长规整度、套话密度、句式套路、句首趋同、具体锚点、标点习惯、段落均匀度、句间重复、信息均匀、口语度；支持文体自适应（议论文/学术/公文/叙事/口语）、按你的反馈校准分界、自定义套话词表。
- **zhv3 深度学习模型**（本地 ONNX 推理，ICLR 2024）：针对 DeepSeek-V3、GPT-4 等新一代大模型训练的中文检测模型；全文滑动窗口（≤12 窗）逐段打分 + 热度条，长文也能看到哪一段最像 AI。
- **详细报告**：逐句明细（句内 AI 值）、命中的套话标注、导出完整 Markdown 报告。

> 分数是统计特征，不是任何商业 AIGC 检测器的结论；高分说明「像」，不等于学术不端。

## 安装

在 DSH 的「设置 → 插件」中把本仓库的索引 URL 加入自定义插件索引（见 [PUBLISH.md](PUBLISH.md)），然后在插件市场/发现区安装；或直接用插件管理器安装 Git 地址：

```
git+https://github.com/zry-2008/dsh-aigc-checker.git#<commit>
```

首次使用模型判定时，面板会提示**下载模型（约 390 MB，来自本仓库 Release，仅一次）**；之后完全离线可用。统计引擎不需要下载任何东西。

## 模型

- 模型权重 `yuchuantian/AIGC_detector_zhv3`（Apache-2.0，可再分发），见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- 发布形态的模型文件（`model.onnx` + `model.onnx.data` + `vocab.txt`）托管在 GitHub Release；插件首次运行自动下载到 `~/.dsh/aigc-checker/models/zhv3/`。
- 开发形态：把模型目录放在插件目录 `models/zhv3/` 下即可，无需下载。

## 目录

```
.
├── index.js            # Host 侧：探测 8899 端口，服务不在时自动拉起
├── client.js           # 浏览器侧：检测面板 UI 与启发式引擎
├── model_server.cjs    # zhv3 ONNX 推理服务（127.0.0.1:8899）
├── cordis.patch.yml    # 侧栏入口声明
├── locale/             # 面板入口文案
└── docs/               # 插件详情
```

## 许可

插件代码 MIT；模型权重 Apache-2.0（版权归原作者）。
