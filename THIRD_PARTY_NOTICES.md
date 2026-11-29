# 第三方组件声明（Third-Party Notices）

## zhv3 中文 AIGC 检测模型

本插件随同发布（或在首次运行时下载）的深度学习模型权重来自以下开源项目：

- **模型**：`yuchuantian/AIGC_detector_zhv3`
- **出处**：https://huggingface.co/yuchuantian/AIGC_detector_zhv3
- **代码仓库**：https://github.com/YuchuanTian/AIGC_text_detector
- **论文**：Multiscale Positive-Unlabeled Detection of AI-Generated Texts (ICLR 2024 Spotlight, arXiv:2305.18149)
- **许可证**：Apache License 2.0

该模型权重按 Apache License 2.0 的条款许可，允许再分发与本地部署。
Apache License 2.0 全文见：https://www.apache.org/licenses/LICENSE-2.0

随模型文件分发的 Apache-2.0 LICENSE 副本应保存在模型目录内（`models/zhv3/LICENSE.apache-2.0`）。

## onnxruntime-node

推理运行时使用 [onnxruntime](https://github.com/microsoft/onnxruntime)（MIT License），
经 npm 依赖安装，未包含在本仓库中。
