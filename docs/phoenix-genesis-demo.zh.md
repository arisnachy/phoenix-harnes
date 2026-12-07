# PHOENIX Genesis：可运行演示与控制台诊断

[English](phoenix-genesis-demo.md) | 中文

目标：使用一家 **完全虚构** 的医院验证控制台、机构登记和报告的 **实际** 功能，不连接设备、病历、人员或生产数据。

## 可复现的 PowerShell 测试

使用 Node.js 24 或更高版本，在 PHOENIX 仓库根目录运行：

~~~powershell
$demo = Join-Path $env:TEMP "phoenix-genesis-demo-manual"
pnpm genesis:demo $demo
~~~

该命令需要一个 **新目录**。如果目录已存在，程序会拒绝覆盖，请改用其他名称。

命令会生成：

- `genesis.sqlite`：独立的机构数据库。
- `fuente_sintetica.txt`：合成证据。
- `diagnostico.json`：包含来源 SHA-256 指纹的诊断数据。
- `diagnostico.html`：清晰、独立且可打印的报告。
- `poa-borrador.json`：年度运营计划（POA）示例，未经批准。
- `LEEME-DEMO.txt`：控制台探索指南。

### 使用演示数据库打开控制台

~~~powershell
$env:PHOENIX_GENESIS_DB = Join-Path $demo "genesis.sqlite"
$env:PHOENIX_GENESIS_ADMIN_TOKEN = node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
pnpm genesis
~~~

在 **同一台计算机** 上打开 `http://127.0.0.1:8767/`，输入刚生成的令牌。选择 `hospital_genesis_demo`，然后访问：

1. **概览：**两个院区、七个单位和已登记的数据。
2. **医院普查：**三个区域已评估，其中两个有虚构证据支持，57 个尚未评估。这不表示存在 60 项真实服务。
3. **管理诊断：**各区域优先事项、文档覆盖情况和预算。可从控制台下载 HTML 或 JSON。
4. **规划：**目标、指标以及 POA 草案。
5. **技术：**用于演示的 HIS，尚未集成。
6. **PHOENIX 网络：**局域网设计；没有已安装或已连接的实例。

**注意：**120 个岗位是虚构的汇总数据；45 张床位和 34 张已占用床位仅用于测试。不会创建患者或病历。USD 和 DOP 金额均为假设值，不提供汇率报价，也不进行货币换算。

如果 `pnpm genesis` 已在运行，请先停止该控制台，再用虚构数据库启动另一个实例。同一地址的 8767 端口仅允许一个进程监听。

演示结束后，关闭控制台，并仅在确认 `$demo` 是测试目录后删除它。生成器不会删除或修改默认的机构数据库。

## Kira/PHOENIX 对话提示词

使用上述命令创建演示后，将以下内容粘贴到 PHOENIX 并评估结果：

> 以 PHOENIX Genesis 的身份工作。回答之前，先检查是否有能读取 Genesis 控制台或其本地 API 的真实工具。使用可用工具调查虚构医院 `hospital_genesis_demo`，列出两个院区、七个单位、120 个岗位、45 张测试床位、三个已评估区域，以及目标、预算和优先事项。核查证据、状态和一份 POA 草案。不要声称任何 Fabric 实例已连接或已安装。如果不能调用 API 或从对话中读取 Genesis 数据库，请明确说明，并给出控制台操作步骤。不要编造操作、指标或访问权限。

### 重要限制

Genesis 控制台是仅监听 `127.0.0.1` 的本地 HTTP 服务，**不会自动成为 Kira 的对话工具**。该提示词也测试 *工具路由*：如果 PHOENIX 对话中没有 Genesis 适配器，就不能声称创建或查询了记录。本地控制台和 CLI（命令行界面）均可实际运行，用于测试这些功能。

演示不能视为临床验证或医院运营许可。生产环境还需要基于角色的加密保管库、高级 CAD/BIM/OCR 解析、真实的 HIS 桥接、机构授权、工作站部署，以及带签名和回执的正式报告。
