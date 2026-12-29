# PHOENIX Game Studio — 离线可玩示例

[English](README.md) | 中文

这些**原创、离线运行**的示例建立了可复用的游戏机制，而非承诺完美商业美术、成品级音效或自动支持所有引擎。

## 运行方式

使用现代浏览器打开 `jungle-echo.html` 或 `lumen-circuit.html`，也可以把完整 HTML 作为 MIME `application/vnd.phoenix.game+html` 发布在 PHOENIX 中。聊天内预览通过隔离的 iframe 运行内联脚本，不需要外网或 CDN。

- **Jungle Echo**（横版射击）：A/D 或方向键移动；空格/上/W 跳跃；J/K 射击；I 斜向上瞄准；O 斜向下瞄准；M 控制声音；另有触摸按钮和重启功能。
- **Lumen Circuit**（解谜）：点击或触摸方块使其旋转；方向键移动键盘选择；Enter/空格旋转选中方块；New Game 开始新游戏。
- 两者均在用户操作之后启用 WebAudio，且都可以关闭声音。

## 可复用基础

- `game-kit.js` 包含解析式双骨骼反向运动学、协调的双腿与手臂、与武器瞄准同步的手部、方向控制、动画帧计算、视差和简单的有界敌人决策。由于预览不能下载外部文件，`jungle-echo.html` 已将它内嵌。
- 游戏工件检查支持按类型配置的 `gameType`（横版射击、平台、俯视动作、竞速、解谜、策略、RPG、节奏、模拟、3D 和自定义），因此解谜与竞速游戏无需伪造首领或枪械。
- 示例包含两种实际游戏循环：射击战斗和连接/旋转谜题。其他类型的配置只验证结构，不会自动生成该类型的实际游戏玩法。

## 全角色与场景的制作计划

制作具象横版射击游戏前，先运行 `node examples/game-studio/plan-game-assets.mjs jungle-echo.manifest.json game-plan.json`。该工具为主角、所有声明的敌人类型、首领各阶段、视差背景层、武器、弹丸、能力、道具、特效和音效创建**待办**任务。Kira 与 La Forja 必须真正制作并整合相应资产；此工具不会自动绘图。

达到制作完成标准的横版射击游戏中，每个 `art.enemies[].id` 和 `art.bosses[].id` 都必须对应真实的游戏实体，并有不同的 PNG 图集、帧网格和动画。首领的每个阶段需要通过 `phaseAnimations` 关联实际帧索引。每个 `level.layers[].id` 都需要对应 `art.backgrounds[].id`；此外需要 `art.weapons`、`art.projectiles`、`art.powers`、`art.props` 和至少两种不同的 `art.effects`。仅将图片嵌入 HTML 却未真正绘制，不能通过发布检查。音质和视觉完成度仍须在实际运行的游戏中验证。

## 复用已有素材和音效

可使用 `node examples/game-studio/plan-game-assets.mjs manifest.json plan.json assets.json` 读取现有素材清单。规划器会核验本地 PNG/WAV/OGG/MP3 文件签名、游戏美术 ID 及声音事件 ID，并报告 `reusable-needs-integration`、`existingAssets.unbound` 和 `existingAssets.invalid`。优先复用已有文件，生成新资源后立刻接入动画、绘制或音频事件；不可仅凭文件存在就认定游戏完成。打包器拒绝没有可检测绘制或播放路径的素材，动态渲染器仍需实际游戏画面与声音测试。

## 发布清单与美术资源

Game Studio 通过真正的模型工具 `phoenix_game`，在 Phoenix 聊天中发布可玩的独立 HTML。其 `phoenix-game-manifest` JSON 必须如实描述游戏；缺少清单是**结构错误**，并不能证明 JavaScript 启动失败。白屏问题还需通过运行时和浏览器控制台排查。

- 元数据示例文件：`jungle-echo.manifest.json`（射击）和 `lumen-circuit.manifest.json`（解谜）。这些文件描述真实示例实现；不要把射击游戏清单复制进竞速或解谜游戏。
- 对于精灵图，创建本地 `images.json`，例如 `{"images":[{"id":"hero-art","path":"assets/hero-atlas.png"},{"id":"jungle-bg","path":"assets/jungle.png"}]}`，然后运行 `node examples/game-studio/embed-game-assets.mjs input.html images.json with-assets.html`。PNG 字节会在游戏代码之前内嵌进离线 HTML。
- 运行 `pnpm exec tsx examples/game-studio/prepare-game.ts with-assets.html manifest.json publishable.html`，完成结构预检并生成唯一正确的内嵌清单。工具拒绝不一致或重复的元数据，不会编造缺失的行为。
- 有具象角色的游戏必须明确指定 `art.mode`：精灵与动画未完成时用 `prototype`；审核过的主角和背景 PNG 已内嵌时用 `production`。成品美术还需声明 `art.designReference`、`art.hero.imageId`、`frameWidth`、`frameHeight`、idle/run/jump/fall/shoot/hurt/death 的帧索引及 `art.backgrounds[].imageId`。发布工具拒绝缺失、未关联运行代码或未被 `drawImage` 使用的素材。
- 高质量人物概念画**不是**可播放的动画角色。应制作真正透明的精灵帧图集，将其绑定到动作状态，在实际运行的游戏里截图并比较跑动、瞄准和射击动作与已批准的角色设计。

## 验证与局限

- 确定性的 JavaScript 帧与输入冒烟测试覆盖源码，包括方向性角色运动和谜题交互。
- 源码或清单检查**不等于**视觉质量保证、动画对比或可听声音的播放测试。新的游戏必须在真实浏览器或设备上，通过截图、动画录制、声音试听、输入及性能测量进行验证。
- 程序化人物形状、振荡器音效和简单敌人决策只是技术参考，不能替代一致的精灵图集、精细背景、多轨声音混音、合法的原创或授权角色美术，以及完善的游戏平衡。
- Kira 的 `.agents/skills/phoenix-game-studio/SKILL.md` 说明了游戏类型路由、真实资料研究、专家协作、动画与素材制作、质量检查和停止条件。

### 独立 HTML 候选游戏的运行时验证

结构检查通过不代表游戏可以交付。作者应在 phoenix-game-manifest 中设置 runtimeQA.keyboard（例如 ArrowRight），并提供真正可见、连接到游戏操作的控件：

- data-phoenix-game-start：支持点击和触摸的开始按钮。
- data-phoenix-game-state：可见的游戏状态，开始前 data-phoenix-phase="title"，开始后为 "playing"。
- data-phoenix-game-action：触摸操作按钮，能改变上述实际游戏状态。
- data-phoenix-game-restart：可见的重新开始按钮，回到标题或重置状态。

从代码仓库运行：

```sh
pnpm exec tsx apps/web/game-runtime-qa.ts PATH_TO_GAME.html
```

验证器使用独立离线 Chromium，检查桌面点击与键盘、手机触摸、响应式布局、重启及外部窗口的同款沙箱。报告包含源文件和截图 SHA-256，但不证明美术、音频、完整关卡或商业发布质量。如果浏览器、运行时协议缺失或任何测试失败，游戏保持未验证。还需在 PHOENIX 聊天内实际体验；验证器复现沙箱，而非整个桌面应用。主机级画质需求必须使用原生 Godot 制作流程、经审核的美术与动画、场景地形及独立游戏和音频测试，不能用 HTML 模仿替代。
