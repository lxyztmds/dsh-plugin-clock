# Changelog

## 0.1.1 — 2026-12-04

- 安装 / 回滚 / 自检文档改为从 `DSH_HOME`（缺省 `~/.dsh`）与 `DSH_PROFILE` 推导，不再写死本机路径。
- `scripts/verify-install.mjs` 默认使用 `$DSH_HOME/profiles/$DSH_PROFILE`，仍可用参数覆盖。

## 0.1.0 — 2026-12-04

首个版本。

- `clock` 工具：精确本地时间、时区、本会话 / 本轮 / 距上一模型步骤的实耗。
- `[clock]` 步骤提示：上一步实耗达到阈值（默认 20 秒）时，在历史尾部追加一行；快步骤不打扰。
- 一条常量系统提示，教模型如何解读 `[clock]` 行，不改动其余系统提示。
- 纯函数单测 12 项 + 假 ctx 集成测试 9 项；`scripts/verify-install.mjs` 安装自检。
- 已在本机 `desktop` profile 完成运行态实测（工具误差 0 秒、步骤提示数值自洽）。
