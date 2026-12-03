# 免费本地 IP 风险信息任务清单

方案见 [plan.md](plan.md)。功能、测试和浏览器验收已完成；RSS 增量目标仍未达到。详见 [实施报告](../docs/verification/ip-risk-2026-10-29.md)。

## 1. DROP 解析与本地查询核心

依赖：无。规模：中（5 个源码/测试文件，另更新依赖清单和锁文件）。

文件：`lib/risk/types.ts`、`lib/risk/sources.ts`、`lib/risk/matcher.ts`、`lib/risk/assessment.ts`、`tests/risk.test.ts`；`package.json`、`pnpm-lock.yaml`。

- [x] 用 ipaddr.js 的公开 API 处理 IPv4/IPv6/CIDR，按前缀长度查询；以 DROP 小型固定样本验证完整链路。
- [x] 解析逐行 JSON 和 metadata，正确处理网段边界、重叠、映射地址与合法空名单。
- [x] 实现 high/review/no_known_evidence/unknown，缺数据不能变成否定结果。

验证：`pnpm exec tsx --test tests/risk.test.ts`、`pnpm typecheck`、`pnpm lint`。

## 2. DROP 查询 API 与页面

依赖：1。规模：中（5 文件）。

文件：`lib/risk/database.ts`、`app/api/risk/route.ts`、`components/ip-risk.tsx`、`components/ip-info-card.tsx`、`tests/risk-api.test.ts`。

- [x] 从本地快照载入 DROP 并查询；新装无快照时显示数据未准备，已有快照时可用。
- [x] `/api/risk` 复用输入检查和限流，响应含来源、命中依据和数据状态；查询不联网。
- [x] 页面独立加载，不阻塞现有查询，快速切换地址不显示旧结果，内网不请求。

验证：`pnpm exec tsx --test tests/risk-api.test.ts tests/ui-render.test.ts`、`pnpm typecheck`、`pnpm lint`、`pnpm build`；浏览器查看加载/有数据/无快照/快速切换。

## 检查点 A

- [x] 本地 DROP 快照 → API → 页面完整可用。
- [x] 基础查询、地图、网络信息仍正常；记录浏览器结果。

## 3. 自动更新与恢复

依赖：2。规模：中（4 文件）。

文件：`lib/risk/database.ts`、`lib/risk/sources.ts`、`instrumentation.ts`、`tests/risk-update.test.ts`。

- [x] 启动加载持久快照，后台补齐/定时更新，支持 `RISK_AUTO_UPDATE=0`，正常查询不触发下载。
- [x] 正确处理 200/304、临时文件替换、超时、损坏响应、合法空数据、旧数据删除和来源独立失败。
- [x] 自动/手动共用请求间隔；失败保留旧数据及错误，状态按时间转为 stale。

验证：`pnpm exec tsx --test tests/risk-update.test.ts tests/risk-api.test.ts`、`pnpm typecheck`、`pnpm lint`；真实下载后断网重启检查本地查询。

## 4. VPN、机房或 VPN、Tor 属性

依赖：3。规模：中（5 文件）。

文件：`lib/risk/sources.ts`、`lib/risk/types.ts`、`lib/risk/database.ts`、`lib/risk/assessment.ts`、`tests/risk.test.ts`。

- [x] 接入剩余 5 个来源文件，保留来源类别，不把 datacenter 合集显示为纯机房。
- [x] Tor 地址去重并保存最近观测时间；IPv6 Tor 明示 unsupported，不输出否定判断。
- [x] 属性匹配不提高恶意风险等级；缺失、过期和部分来源失败有明确状态。

验证：`pnpm exec tsx --test tests/risk.test.ts tests/risk-update.test.ts tests/risk-api.test.ts`、`pnpm typecheck`、`pnpm lint`。

## 检查点 B

- [x] 7 份来源更新、重启、查询及状态表达正常。
- [x] IPv4/IPv6 独立验收；属性和风险未混淆。

## 5. 完整页面表现

依赖：4。规模：中（4 文件）。

文件：`components/ip-risk.tsx`、`components/ip-info-card.tsx`、`app/globals.css`（仅现有样式不足时）、`tests/risk-ui.test.ts`。

- [x] 显示属性、风险依据、来源详情、检查时间、历史记录和失败原因；复用现有版式。
- [x] 用已有 IPInfo 比较注册/定位国家；缺字段显示数据不足，不推导住宅或平台可用性。
- [x] 桌面/手机、明暗主题及快速切换地址正常；未命中不使用“安全”“纯净”文案。

验证：`pnpm exec tsx --test tests/risk-ui.test.ts tests/ui-render.test.ts`、`pnpm typecheck`、`pnpm lint`；真实浏览器验证四种尺寸/主题组合及竞态状态。

## 6. 运维入口与使用文档

依赖：4。规模：中（5 文件）。

文件：`app/api/health/route.ts`、`app/api/init/route.ts`、`tests/risk-admin.test.ts`、`README.md`、`Dockerfile`（仅更新数据用途注释，若确需）。

- [x] 健康接口读风险来源状态；不触发下载，不改变基础服务的 HTTP 健康判定。
- [x] 现有初始化/手动更新操作包含风险来源，遵循既有权限及最小请求间隔。
- [x] README 写明数据目录、来源和版权、更新规则、API、离线运行和覆盖边界；复用现有 volume。

验证：`pnpm exec tsx --test tests/risk-admin.test.ts tests/api-guard.test.ts`、`pnpm typecheck`、`pnpm lint`；检查未授权更新拒绝及重启后文件保留。

## 7. 总体验收

依赖：5、6。规模：小；按实际必要性更新 `tests/smoke.test.mjs`，保存验证报告。

- [x] 执行单元、类型、静态分析、构建与生产冒烟测试，记录命令和结果。
- [x] 真实浏览器完成普通查询、域名多地址切换、IPv4/IPv6、错误/过期展示；单元和 CI 不依赖外网实时名单。
- [x] 测量约 7 万条网络记录的查询 p95、稳态和刷新峰值内存；报告配置、样本和限制，不以名单数量宣称识别率。

验证命令：`pnpm test:unit`、`pnpm typecheck`、`pnpm lint`、`pnpm build`、`pnpm test`。首次出现新失败才扩大相关检查范围。

## 完成检查点

- [ ] RSS 稳态增量 ≤32 MiB 的目标尚未达到；功能、测试和浏览器证据已完成。
- [x] 无付费 API 依赖，无第三方密钥要求；缺数据和风险证据表达准确。
- [x] 可供审阅；提交、PR、合并或部署按后续用户要求处理。

## 附加：批量查询跳转错误

- [x] 复现“有坐标地图 → 批量查询”触发 `_leaflet_pos` 清理异常。
- [x] 删除地图重复 stop 清理，由 MapContainer.remove 统一负责。
- [x] 修复后有地图/地图移动期间导航及两条 IP 批量提交均通过。
