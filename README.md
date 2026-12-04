# dsh-plugin-clock

[![test](https://github.com/lxyztmds/dsh-plugin-clock/actions/workflows/test.yml/badge.svg)](https://github.com/lxyztmds/dsh-plugin-clock/actions/workflows/test.yml)

给 DeepSeek Harness 的模型一份**真实的时间流动感**：它不只是知道"现在是几点"，还知道"刚才那一步其实花了 2 分 18 秒"。

## 它补的是哪一块

DSH 内核本身每步会给模型盖一个绝对时间戳（`Time sampled while preparing turn N, step M`），但"距上一步实际过了多久"并不总是出现，也没有任何工具能让模型在长任务中途问一次时间。本插件补三样：

1. **`clock` 工具**——随时查精确本地时间、时区、本会话/本轮已过多久、距上一模型步骤多久。
2. **`[clock]` 步骤提示**——每个模型步骤前，只有当上一步实耗达到阈值（默认 20 秒）时，才在历史**尾部**追加一行；快步骤完全不打扰。
3. **一条常量系统提示**——告诉模型 `[clock]` 行是插件注入的、代表真实流逝的时间，需要精确时间就调工具。文本恒定，不破坏前缀缓存。

它**不**做的事：不改系统提示的其余部分、不接管内核的时间戳、不在每个步骤重写提示（那会每步洗掉前缀缓存，代价远大于收益）。

## 两种注入方式为什么选尾部追加

`[clock]` 行是带 `source.kind = 'dsh-plugin-clock:step-tail'` 的 user 消息，只追加在当前请求的末尾：

- 系统提示保持稳定 → 前缀缓存只在尾部失效，不整体重算。
- 与内核既有的绝对时间戳互补而非重复：内核报"现在几点"，这里报"这一步实际花了多久 + 本轮已过多久"。

## 安装

插件是 profile 的一个 bundle：`profile/package.json` 的 `dsh.profile.bundles` 引入包名，包自带的 `cordis.patch.yml` 把插件行插进加载树。

**路径一律从 `DSH_HOME` 推导，不要写死。** DSH 的数据目录就是 `DSH_HOME`，未设置时默认 `~/.dsh`（Windows 上是 `C:\Users\<你>\.dsh`）：

| 用途 | 路径 |
| --- | --- |
| 本地插件目录 | `$DSH_HOME/plugins-local/` |
| profile 目录 | `$DSH_HOME/profiles/<profile>/`（Desktop 版是 `desktop`） |
| 本插件安装位置 | `$DSH_HOME/plugins-local/dsh-plugin-clock` |

> ⚠️ 安装目录不要含中文或空格：pnpm 与 Windows 命令行链路会把非 ASCII 路径错误转码。如果 `DSH_HOME` 本身含中文（例如用户名是中文），请换一个纯 ASCII 目录并设置 `DSH_HOME` 指向它。源码目录放在哪里都可以。

### 方式一：图形界面（推荐）

1. 打开 DSH 侧边栏的**插件**页；
2. 在安装输入框填入插件目录的绝对路径（`$DSH_HOME/plugins-local/dsh-plugin-clock`，或你 clone 下来的源码目录）；
3. 装好后默认启用；纯 Host 端插件在新会话里立即出现在工具列表中。

### 方式二：手工（PowerShell）

```powershell
# 0) 路径全部由 DSH_HOME 推导
$DshHome   = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME ".dsh" }
$Profile   = Join-Path $DshHome "profiles\desktop"
$PluginDir = Join-Path $DshHome "plugins-local\dsh-plugin-clock"

# 1) 备份 profile 清单
Copy-Item "$Profile\package.json" "$Profile\package.json.bak-clock"
Copy-Item "$Profile\pnpm-lock.yaml" "$Profile\pnpm-lock.yaml.bak-clock"

# 2) 拷到安装目录（源码目录可以是中文路径，安装目录不能）
robocopy "<插件源码目录>" $PluginDir /E /XD node_modules .git test

# 3) 装进 profile
pnpm --dir $Profile add ("file:" + ($PluginDir -replace "\\","/"))

# 4) 把 bundle 名写进 profile 清单（幂等，只追加 bundles）
node (Join-Path $PluginDir "scripts\install-bundle-entry.mjs") (Join-Path $Profile "package.json")
```

bash 下等价写法：

```bash
DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
PROFILE="$DSH_HOME/profiles/desktop"
PLUGIN="$DSH_HOME/plugins-local/dsh-plugin-clock"
```

安装自检同样走这套默认值（`DSH_HOME` / `DSH_PROFILE`），不传参也能跑：

```bash
node "$PLUGIN/scripts/verify-install.mjs"
```

不需要改 profile 的 `cordis.patch.yml`：`id: clock` 这一行由包自带的 `cordis.patch.yml` 提供。要调参或停用，再按 id 定向覆盖。

## 配置

在 profile 的 `cordis.patch.yml` 里按 id 覆盖（文件顶部是 patch 层，直接写 `- id: clock` 加 `config:` 即可）：

```yaml
- id: clock
  config:
    stepNotice: tail
    minGapMs: 20000
    timeZone: Asia/Shanghai
    locale: zh
```

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `toolName` | `clock` | 模型侧工具名；改名只影响调用，不影响注入 |
| `stepNotice` | `tail` | `tail` = 阈值触发时追加一行；`off` = 只保留工具 |
| `minGapMs` | `20000` | 上一步实耗达到该毫秒数才追加；`0` 表示每步都追加 |
| `timeZone` | 空 | IANA 时区名；留空跟随系统，非法值回退系统 |
| `locale` | `auto` | `auto` / `zh` / `en` |
| `includeAbsoluteTime` | `true` | `[clock]` 行是否带绝对时刻 |
| `guidance` | `true` | 是否挂那条常量系统提示 |

## 验证

**单测**（不需要 DSH，桩在测试时临时装进 `node_modules`，跑完删除）：

```bash
node test/time-core.test.mjs   # 12 项：时长/时区/阈值/跨轮/去重/文案
node test/plugin.test.mjs      # 9 项：注册、注入、降级、工具输出
```

> 本机沙箱禁止 `node --test` 派生子进程（`spawn EPERM`），所以直接执行测试文件；两者都会打印用例与退出码。

**装好后的人工确认**：

1. 重启 DSH Desktop（或等 HMR 加载），确认日志里没有 `clock` 相关报错；
2. 开一个**新会话**（工具清单在会话开始时固定，旧会话看不到新工具）；
3. 让模型调用一次 `clock`，把返回值与宿主 `date` 对比，误差应 ≤ 2 秒；
4. 让它跑一个 `sleep 40` 之类超过阈值的步骤，下一步的模型可见历史里应出现且只出现一条 `[clock]` 行。

## 已知限制

- **会话恢复**：插件状态在内存里，DSH 重启后"本会话已进行"从插件启动算起，不是真正的会话起点；重启后第一轮会被当作新一轮。
- **`[clock]` 是 user 角色消息**：即便带 `source.kind` 标记，界面上仍按普通消息渲染。
- **阈值是取舍**：默认 20 秒。调到 0 会让每个步骤都多一段文本，长会话里成本可观。
- **时区错了只在加载时回退**：`timeZone` 非法会静默回退系统时区并打一条 warn，不会在每次调用里反复报错。
- **子代理各有一条时间线**：每个 agent 独立计时，子代理看到的是它自己的步骤节奏。
- **不替代内核时间戳**：内核那行 `Time sampled…` 仍然在；本插件是补充。

## 回滚

路径同样由 `DSH_HOME` 推导（未设置时默认 `~/.dsh`）。

1. 恢复 `package.json` / `pnpm-lock.yaml` 的备份（若有）；
2. `pnpm --dir "$DSH_HOME/profiles/desktop" remove dsh-plugin-clock`；
3. 删除 `$DSH_HOME/plugins-local/dsh-plugin-clock`；
4. 重启 DSH Desktop。

只想临时关掉的话，在 profile `cordis.patch.yml` 写 `- id: clock` + `disabled: true` 即可，不必卸载。

## 验证记录

安装环境：Windows 10.0.26300，DSH Desktop（`app.asar` 内置宿主），profile `desktop`。

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 纯函数单测 | 12/12 通过 | `node test/time-core.test.mjs` |
| 假 ctx 集成测试 | 9/9 通过 | `node test/plugin.test.mjs`（注册、阈值、跨轮、去重、降级、工具输出） |
| 安装自检 | 6/6 通过 | `node scripts/verify-install.mjs`（依赖、bundles、链接、patch 行、导出） |
| 包解析 | 5/5 通过 | 从 profile 解析 clock / shengdao-kb / deepseek-search / dsh-ops / dsh-context 全部成功 |
| 运行态 | 通过（2026-12-04 15:01 起实测） | 见下方“运行态实测” |

安装备注：

- 系统 `pnpm 10.33.1` 与 profile 的 store（`v11`）不匹配，`pnpm add` 被 `ERR_PNPM_UNEXPECTED_STORE` 拒绝；
  改用 DSH 自带的 `pnpm 11.28.5`（本机路径，仅作记录：`D:\dsh-home\dsh-runtimes\dsh-next-primary-runtime\dependencies\pnpm\bin\pnpm.mjs`，用自带 node 执行）后安装成功。
- 安装前已备份：`package.json.bak-clock-<时间戳>`、`pnpm-lock.yaml.bak-clock-<时间戳>`。
- 安装后 `pnpm` 报告 `Packages: +1 -15`（清理了 15 个不在清单里的残留包）；其余 4 个插件包仍可正常解析。

### 运行态实测（2026-12-04 15:01–15:05，重启后的同一会话）

| 检查 | 实测 | 结论 |
| --- | --- | --- |
| `clock` 工具存在 | 调用成功：`local: 2026-12-04 15:01:51`、`Asia/Shanghai`、`+08:00`、`turn: 3` | 已注册 |
| 与宿主时钟一致 | 宿主 `date` 同一时刻 `15:01:51 +0800` | 误差 0 秒 |
| `[clock]` 步骤提示 | 15:01:28、15:01:52、15:03:37、15:04:08、15:04:49 各一行 | 阈值触发正常 |
| 实耗与工具自报一致 | 工具 `sinceLastStepMs: 22689` ↔ 注入行“距上一步 23 秒”；75 秒命令后注入行“距上一步 1 分 45 秒” | 数值对得上 |
| 本轮累计 | “本轮已过 1 分 1 秒 / 2 分 47 秒 / 3 分 59 秒”与 turn 起点推算一致 | 正确 |
| 插件报错 | 日志里检索 `dsh-plugin-clock` 无 warn/error 记录 | 未见异常（日志不含加载明细，不作为证明） |

**仍未验证的一项**：常量系统提示 `## Time awareness` 在本次（恢复的）会话提示词里没有出现。可能是宿主沿用了恢复会话的旧 system header，也可能挂载静默失败；需要在**全新会话**里确认。工具与步骤提示都不依赖它，功能不受影响。
