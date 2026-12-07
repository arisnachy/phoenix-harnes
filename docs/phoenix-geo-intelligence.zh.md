# Phoenix Geo Intelligence：集成界面约定（v1）

[English](phoenix-geo-intelligence.md) | 中文

**状态：** 原生地图界面 v1。此版本不提供服务器端的地理编码、路线规划或空间分析。它属于 Phoenix Universal Mission Engine，不是独立应用。

## 通过实际工具交付原生地图

引擎包含 React 地图查看器 `GeoMap`，但不会仅凭 Kira 的回答声称存在地图就发布地图。对于真实地理数据，Kira 调用 `phoenix_geo_map`，提供 `title`、`map.source` 和已核实的 WGS84 图层。工具结果在聊天中生成持久化产物，MIME 类型为 `application/vnd.phoenix.geo+json`，并与 `generative-ui` 代码块共用查看器。回执中的 `artifactId` 只能确认工具发出了该产物约定，**不能**证明用户点击过，或客户端已截图。

对于多米尼加共和国或其他真实地图，不要使用 `phoenix_scene_map`。研究未提供可核实的坐标或可比较的区域统计时，Kira 应明确说明这项限制，不得捏造点位、多边形、省级比率或排名。尤其是，某地的高血压样本结果不能自动代表整个省。

聊天中的缺图提示会区分两种情况：地图可能是单独的产物，或者消息本身确实缺少地图代码块。提示按钮针对真实地理数据请求 `phoenix_geo_map`，仅针对虚构世界请求 `phoenix_scene_map`。

## 由 Kira 生成

用户需要空间可视化且已有**经核实的坐标**时，Kira 可以提供如下 **generative-ui** 代码块：

```generative-ui
{
  "component": "geo_map",
  "version": 1,
  "props": {
    "id": "sucursales-octubre",
    "conversationId": "id-opcional-si-se-conoce",
    "title": "Rendimiento de sucursales",
    "subtitle": "Selección territorial",
    "theme": "business",
    "source": "Archivo de sucursales proporcionado por el usuario",
    "updatedAt": "2026-10-20",
    "metric": "Ventas",
    "center": { "lng": -70.704, "lat": 19.451 },
    "zoom": 11,
    "layers": [
      {
        "id": "puntos", "name": "Sucursales", "kind": "points",
        "features": [
          {"id":"s-1","label":"Sucursal A","coordinates":[[-70.704,19.451]],"value":120,"color":"#15926b"}
        ]
      }
    ]
  }
}
```

只接受有效的 `geo_map`。坐标和几何采用 **[经度, 纬度]（WGS84）** 顺序，视图以 `center: {lng,lat}` 定义。图层类型包括 `points`、`line`、`polygon`、`heat`。v1 的 `heat` 用圆形符号表示数据，不做密度插值。真实地图支持缩放、平移、图层显示切换、选择、标签，也可以把上下文传入 Kira 的输入框，并导出 GeoJSON、CSV 和矢量 SVG。SVG 不包含栅格底图，且会声明这一限制，以免报告读者误解。

`conversationId` **必须**是会话上下文的真实、稳定 ID；不得在不同会话间复用通用 ID。只有中心点与缩放级别会保存在本地，使用按会话和地图隔离的键。地图规范是消息本身的一部分，因此保留在历史记录中，也可重新生成。数据通过现有工具从文档或连接器获取，不得捏造地点、数值或路线。

用于学术报告时，导出 SVG 并附上完整图例、来源、日期、单位、坐标系与方法。报告由现有编辑及 PDF 流程编制；地图组件本身不保证生成 PDF。为确保可复现性，优先使用几何矢量 SVG 和 GeoJSON。

## 限制与扩展

- 首次渲染不引入新的 npm 依赖。OpenStreetMap 栅格瓦片须遵守其使用政策，界面应显示归属说明，不支持离线下载。大量商业使用前，应配置有许可的提供商或自建服务器。
- 上限为 12 个图层、3,000 个几何对象，每个对象最多 400 个顶点。大规模聚合留给未来使用 PostGIS、H3 或 deck.gl 的后端，不应在浏览器后台悄悄执行。
- 地图交互不会授予模型新的权限，也不会让它访问设备位置。选择操作只将文字添加到输入框，不会静默执行后续操作。
- 外部空间数据查询和地理编码必须使用获授权的提供商，并具备同意和可追溯记录。避免通过精确点位或过小区域识别患者。
- 尚未实现：地理编码引擎、路线与等时圈、汇总空间统计、集成 PDF 导出、三维地图与 PMTiles、时间图层，以及与宿主持久化数据集的双向集成。

## v1 验收标准

验证：无效规范不会执行代码；使用不同 ID 的两个会话彼此隔离；联网时可见地图瓦片；可平移和缩放；选择结果可传入输入框；图层可关闭；能导出矢量 SVG 和有效 GeoJSON；CSV 能防止公式注入；`localStorage` 中的视图状态互相隔离。

界面会从 `AssistantNodeView` **自动将真实会话 ID** 传给渲染器。规范中的可选字段不能覆盖或破坏宿主的隔离机制。也可以渲染 MIME 类型为 `application/vnd.phoenix.geo+json` 的 JSON 产物，但不会执行脚本。

## 实际地点编译器

如果 CSV（列为 `latitud`、`longitud`、`nombre` 和 `ventas` 或 `valor`）或 GeoJSON 中包含经核实的坐标，可以用通用引擎的下列命令生成地图规范：

```powershell
pnpm geo --input datos.geojson --output mapa.geo-map.json --source "Registro oficial" --title "Análisis territorial" --theme research --polarity neutral --report mapa-metodo.md
pnpm test:geo
```

CSV 同时支持英文列名。方向参数可选：`higher-better` 表示高值用绿色，`higher-worse` 表示高值用红色，`neutral` 表示不解读指标。不能假定发病率高就是表现好；方向必须由研究明确规定。用 JSON 作为交付文件，用 Markdown 记录科学报告的研究方法。当前计算仅为描述性统计；公路距离、等时圈和按人口调整的流行病学分析仍需要专门模块。
