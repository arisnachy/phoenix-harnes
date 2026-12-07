# PHOENIX Genesis：机构准备情况简报

[English](phoenix-genesis-readiness-brief.md) | 中文

PHOENIX Genesis 可生成一份**可复现的草案**，帮助管理层、规划团队和部门负责人了解在推进数字化或开通服务之前还有哪些事项需要调查。

简报只整合 Genesis 已记录的信息：机构访谈、组织单元、清单、软件、预算、部门目录以及对这些部门是否存在的评估。

**它不是经批准的 POA/POE、服务许可或监管报告。** 它不会查询外部 API，也不会虚构数值。

## 两种格式

- **独立、可打印的浅色主题 HTML：**包括六项指标、部门评估条、各大领域的进度、按优先级排列的待办事项，以及按币种列出的申报成本。
- **JSON：**结构化文档，包含所有调查行动、来源、分类和 SHA-256 指纹，供日后与仪表板、POA 系统、审计工具和数据分析集成。

HTML 会对机构内容进行转义，以免恶意输入被解释为脚本。它不会从互联网加载字体、图片或其他资源。

## 命令

在 PHOENIX 中运行以下命令。需要 Node.js 24 或更高版本，而且机构须已注册：

~~~powershell
node scripts/phoenix-genesis-readiness-cli.mjs summary hospital_ejemplo
node scripts/phoenix-genesis-readiness-cli.mjs html hospital_ejemplo C:\Informes\genesis_diagnostico.html
node scripts/phoenix-genesis-readiness-cli.mjs json hospital_ejemplo C:\Informes\genesis_diagnostico.json
~~~

在 Windows 上，请使用绝对路径和已存在的目标目录。Genesis **不会覆盖现有文件**。源数据保留在受保护的机构数据库中，不会放在更新程序的临时运行环境内。

用 `PHOENIX_GENESIS_DB` 变量可选择另一个已获授权的机构数据库，无需将其复制进代码库。

## 计算与可追溯性

- **访谈覆盖率：**以当前调查问卷为基准，衡量已回答的问题。
- **已审查和已核验的部门：**以医院普查中的 60 条参考记录为基准，分别跟踪状态和证据。
- **清单和文档：**汇总机构记录的数量，不识别员工或患者身份。
- **优先事项：**已有或外包但缺乏凭证的部门、尚未访谈的部门、待回答的通用问题，以及未获集成许可的旧有系统。
- **预算：**只使用实际录入的预算项目，按币种和周期分别列出；没有经核验的汇率就不换算金额。
- **来源 SHA-256：**根据生成简报时所用的清单与普查状态计算得到的可复现指纹。事实发生变化，指纹也会改变。

生成日期不影响来源指纹。其他行业的简报即使没有临床部门也有效，不会被人为加入 60 个医院部门。

## 安全注意事项

导出的文件可能包含运营数据和部门名称。机构必须将这些文件保存在有访问控制和备份的目录中。只要操作系统支持，Genesis 就会以限制性权限创建文件。

不要将患者数据、简历、工资记录或机密信息添加到 Genesis 的初步数据库中。标为已验证的证据仍需由专业人员审阅，并遵守保管规则。将报告提交给政府、签署报告或给予官方批准均不在此功能范围内。

## 测试

~~~powershell
node --test scripts/phoenix-genesis-readiness-brief.test.mjs
~~~

测试涵盖不虚构事实的初步简报、已有但缺乏证据的部门、USD/DOP 预算、非医疗行业、HTML 注入防护、独立输出、JSON 和防止意外覆盖。
