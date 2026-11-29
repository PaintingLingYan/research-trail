# 研迹 · Research Trail

面向科研实验的本地工作台。用演化路线图串起实验版本，按相同口径比较指标，跟踪论文复现差距。

[打开在线演示](https://research-workbench-o305r31tpsi.qoder.zone/) · [下载 Windows 便携包](https://github.com/PaintingLingYan/research-trail/releases/latest)

## 快速开始

1. **在线体验**。打开演示即可查看样例或导入实验 JSON，浏览器会保存本机改动。
2. **Windows 便携包**。从 Releases 下载 `research-trail-win-x64-portable.zip`，完整解压到可写目录，双击 `启动研迹.bat`。包内包含 Node.js，双击 `停止研迹.bat` 可停止此副本。
3. **Node.js 22+**。克隆仓库后直接运行。Windows 双击 `启动研迹.bat`，macOS 和 Linux 执行 `sh start.sh`。停止时运行配套脚本。应用无需 `npm install`。

```sh
git clone https://github.com/PaintingLingYan/research-trail.git
cd research-trail
node scripts/launch.mjs
```

默认打开 `http://127.0.0.1:4317`。多副本并行运行时可通过 `PORT` 指定不同端口。

## 功能

- **实验演化**。用路线图或树表回溯父子方案和配置变化。
- **A/B 对比**。查看逐折差值、多指标全景和沿祖先路径的演化趋势。
- **论文复现**。按表分组追踪目标实验，核对原文与实现设置。
- **Local Companion**。让受信任的公网静态页直连本机引擎。
- **Codex 同步技能**。把实验、只读监控绑定和论文复现核对项送入本地持久队列。

## 连接本地助手

1. 启动本机研迹，在在线演示点「连接本地助手」，复制弹窗中的站点地址。
2. 回到本机研迹，在顶栏「本地引擎」添加该地址为受信任来源，再复制配对口令。
3. 回到在线演示，填写本机地址与口令，点击「测试并连接」。如浏览器请求本地网络访问权限，允许该站点访问。

## 安装同步技能

Windows 便携包用户直接双击解压目录中的 `安装AI同步技能.bat` 即可一键安装（内置 Node.js，无需命令行）；macOS / Linux 用户可执行 `sh install-skill.sh`，也可在目录中运行 `node scripts/install-skill.mjs`。安装器会自动写入本机路径绑定，重开 AI 助手会话后即可使用 `research-trail-sync`。

SSH 监控读取 `~/.ssh/config` 中的具体 `Host` 别名，也可用逗号分隔的 `RESEARCH_SSH_ALIASES` 指定。监控仅通过已有 SSH 配置读取授权运行目录，远端需提供 `python3`。

## 隐私与验证

独立模式在浏览器本地保存数据。本机模式将数据写入安装目录的 `work/data`。连接本地助手时，浏览器对受信任来源发起的请求直接发送到环回地址。研迹不向托管站点或中央服务上传科研数据。请仅配对你信任的站点。

使用 `node --test test/*.test.mjs` 运行测试。有 Python 3 时会执行采集器与运行日志写入器测试。

项目采用 [MIT License](LICENSE)。
