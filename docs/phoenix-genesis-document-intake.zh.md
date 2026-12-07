# PHOENIX Genesis · 文档导入 v0.1

[English](phoenix-genesis-document-intake.md) | 中文

Genesis 可以读取**已获授权的机构文档**，提取明确写出的发现，并提交人工核验。它不会凭空创建部门，也不会替代现有系统。

## 支持的格式

- UTF-8 纯文本（`.txt`）和 Markdown（`.md`）。
- DOCX（在本地从 OpenXML 中提取 `word/document.xml` 内的文本）。
- **具有文本层的 PDF**，前提是已安装本地 `pdftotext` 可执行文件。在 Windows 上可以安装可信的 Poppler 发行版，并让 PATH 能找到 `pdftotext.exe`。如果缺少提取器，Genesis 会报告没有可用的后端，**不会假装已经读取 PDF**。扫描版 PDF 的 OCR、DWG、IFC 和 BIM 都需要额外的适配器。目前**还无法**对图纸进行视觉解读。

引擎接受已在“证据”中登记、具有 SHA-256 指纹且状态为已核验的内部或公开文档。如果来源在核验后发生变更，引擎会拒绝读取。它**不接受**被归类为受限的文档、简历、工资单、临床记录、凭据、患者数据或其他个人记录。

### 提取内容

它查找以明确标签开头的陈述，例如 `Departamento:`、`Área:`、`Software:`、`Sistema:`、`Comité:`、`Procedimiento:`、`Informe:`、`Sede:`、`Edificio:`、`Camas:`、`Consultorios:` 和 `Servidores:`。系统不会从含义模糊的段落中推断组织结构。

每项发现包含标识符、类别、值、**行号**和提案状态。提取过程不会把数据发送给外部模型，也**不会将全文保存**到 Genesis SQLite；仅保存范围明确的提案和来源文档指纹。

## 使用流程

1. 在“证据”中登记已获授权的 TXT、MD、DOCX 或 PDF。
2. 按照机构的流程核验文件及其分类。
3. 在本地控制台打开 **Documentos 360°**。
4. 指定 `documentId`、`evidenceId`、绝对路径和文件类型。
5. 选择 **Analizar sin guardar**，生成可核验的预览。
6. 批准读取结果后，选择 **Guardar propuestas para revisión**。
7. 选中一项发现并接受或拒绝。对于部门，填写标识符、站点和职能；对于软件，填写系统标识符。登记需要管理员批准。
8. 新系统保持 `pending-authorization` 状态，**不**视为已连接。已登记的部门还需要经过核验的负责人、流程和资源，才能开展业务。

引擎不会在预览时创建组织单位。拒绝发现不会改变组织架构图。已获批准的变更和决定会记入 Genesis 审计日志。

### 需要身份验证的本地 API

- `POST /v1/documents/preview`：仅检查，不写入。
- `POST /v1/documents/inspect`：使用 `approved: true` 登记提案。
- `GET /v1/documents/findings?organizationId=...&documentId=...`：按机构查询发现。
- `POST /v1/documents/decide`：明确作出 `accept/reject` 决定；如需登记组织单位，则提供 `recordId` 和 `siteId`。

该 API 只能从 localhost 上的控制台访问，并受 Genesis 管理员密钥保护。

## 关键限制

1. 识别明确的标题不等于理解整个文档。提案可能过时或缺少上下文，每项都需要审核。
2. 基于模式的隐私数据检测**用于预防，并不全面**。切勿向本版本上传档案或敏感文档。目前仍需要按组织隔离的加密保管库、用途控制以及人力资源和医疗相关权限。
3. 没有经过验证的后端，PDF 提取就不包括 OCR。引擎不会解读图纸几何、BIM 对象、照片中的设备或示意图。
4. 系统不会虚构职位、用户、许可证、费率、班次或服务器。
5. 系统不会根据发现创建或发送正式报告、临床医嘱或财务交易。
6. 文档系统仍需要能引用页码的查看器，以及隔离的提取和 AI 辅助流程。

## 测试

~~~powershell
node --test scripts/phoenix-genesis-document-intake.test.mjs
~~~

测试涵盖合成 TXT 和 DOCX 文档、SHA-256 完整性、机构隔离、拒绝个人内容、幂等性、审计、管理员授权、回滚，以及本地 HTTP API 的实际操作。

本模块是通用 Genesis 的一个**可验证阶段**，既不是完整的数字医院，也不保证能够提取所有格式的内容。
