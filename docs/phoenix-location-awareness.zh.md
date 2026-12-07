# PHOENIX 位置感知

[English](phoenix-location-awareness.md) | 中文

Reality Context 区分客户端位置、配置的位置和 Host 的物理位置。

- 必须先授予浏览器权限。可通过“设置 > 常规 > 测试位置”明确授权并测试传感器。
- 在自己控制的 Windows Host 上，将 Host 启动环境中的 `PHOENIX_REALITY_WINDOWS_LOCATION=1` 设好，然后在 Windows 的“设置 > 隐私和安全性 > 位置”中启用定位，包括允许桌面应用访问位置，再重启 Host。完成这些步骤后，原生探测才会定期运行，不依赖聊天，也不会再弹出权限对话框。若共享或远程 Host 的物理位置并不相关，或者未获授权，不要在其上启用。传感器样本仅保存在 RAM 中；探测失败或样本过期时会移除观测。该来源标识 Windows **Host** 的位置，而非人员或远程客户端的位置。
- 已明确配置的坐标仍然优先，其次是有效的浏览器观测，最后才使用原生定位。原生坐标会进入现有的 Open-Meteo 定位天气查询流程，坐标会发送给天气提供方。因此，开启原生定位也会启用现有的天气查询。
- 可选的离线行政区名称：将 `PHOENIX_REALITY_CIVIC_CATALOG` 设为包含人工整理区域的本地 JSON 数组。每个区域有 latitude、longitude、radiusMeters、country，以及可选的 region、city 和 sector。区域以圆形近似，应采用符合实际边界的保守半径。整个传感器不确定性范围必须落在同一区域内。名称发生冲突时结果保留为未知。此功能不发起公开的反向地理编码请求，不需要 API 密钥，也不产生计费。系统不内置地理目录，能定位到多细的分区取决于目录覆盖范围和精度。
- 要检查结果，请以 mode=full 调用 `phoenix_reality_now`。检查来源、状态、观测时间、有效期、准确度和行政区数据来源。不会根据时区推断位置。

Windows 原生访问和实际传感器质量必须在目标设备上验证；CI 单元测试不等同于真实传感器测试。

## 自动识别地点名称

可以直接询问当前位置，也可以使用 `mode=location` 调用 `phoenix_reality_now`。首次获授权查询时，PHOENIX 会下载 GeoNames 公开的 `cities500.zip` 和 `admin1CodesASCII.txt` 目录，并尝试下载国家详细文件（例如 `DO.zip`），以改善城镇和分区的覆盖。下载使用固定的数据集 URL，不会向 GeoNames 发送坐标，但请求国家文件会暴露国家代码以及常规连接元数据。无需 API 密钥或付费服务。只有公开目录文件会缓存到 `~/.phoenix/geonames-v1`，传感器读数仍是临时的。下载完成后可以在本地查询，包括离线时。GeoNames 提供最近的有名称地点，而非权威边界或街道级证明。不确定性过大或覆盖不足时，不会提供对应的地点名称。来源：[GeoNames](https://www.geonames.org/export/)、[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。现有天气请求保持独立。
