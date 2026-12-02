# 可选 NVIDIA 能力

[English](phoenix-nvidia-capabilities.md) | 中文

## 发现与信任

PHOENIX 保留现有的编排器、权限、模型提供方和沙箱。
配置 `PHOENIX_NVIDIA_CATALOG_SYNC=1` 后，每六小时刷新官方元数据目录。
刷新失败时保留最近一次完整快照。元数据不代表签名有效。
发现和加载托管技能时，使用单独受信任的固定证书进行验证；无效软件包不会公开。
配置 `PHOENIX_NVIDIA_CERTIFICATE` 和 `PHOENIX_NVIDIA_CERT_SHA256`。
不会无人值守地安装远程指令。

## 原生工具与配置

设置 `PHOENIX_NVIDIA_NATIVE_TOOLS=1`，并独立部署所选本地服务。
通过 `PHOENIX_NVIDIA_RETRIEVER_ORIGIN`、`PHOENIX_NVIDIA_DYNAMO_ORIGIN`、
`PHOENIX_NVIDIA_TENSORRT_ORIGIN` 或 `PHOENIX_NVIDIA_CUOPT_ORIGIN`
配置其回环地址。cuOpt 提交还需要 `PHOENIX_NVIDIA_CUOPT_SUBMIT=1`。

- `nvidia_discover`：实时可达性与任务提示，不是执行成功证明。
- `nvidia_rerank`：对现有段落排序，不改变证据。
- `nvidia_specialist_inference`：有界本地推理，不切换模型提供方。
- `nvidia_optimize_submit`：明确授权的优化提交。
- `nvidia_optimize_result`：读取一次结果；验证求解约束。

使用普通的作用域工具注册表和现有授权机制。模型不能选择任意端点。
避免密钥、未经授权的私人数据以及自动重试结果不明确的提交。
服务不可用或繁忙时，优先使用现有的合适工具。
一次仅执行一个原生调用并不等于 GPU 显存租约。

## 诊断与验收

CLI 支持 `dsh nvidia doctor`、`catalog-sync`、`resource-advice`、
`service-probe`、`data-probe`、`sandbox-probe`、`verify`、`install`、
`rerank`、`chat`、`cuopt-submit` 和 `cuopt-solution`。
设置页面显示经过清理的本地目录与最近一次 CLI 执行观测。
资源建议仍然仅供参考；OpenShell 探测不替代同一环境中的沙箱。
服务部署、资源租约、生产 GPU 调度、原生执行遥测、OpenShell 策略强制执行
和真实硬件验收尚未完成。健康探测或请求 ID 不代表结果成功。
未经正常 CI 和实际运行时验证不得提升到生产分支。
