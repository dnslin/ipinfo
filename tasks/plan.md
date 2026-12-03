# IP 风险信息：免费本地数据实施方案

日期：2026-10-29。状态：功能及批量查询修复已实现并验证；32 MiB RSS 增量目标未达到，详见实施报告。任务清单见 [todo.md](todo.md)。

## 目标与范围

提供任意公网 IPv4 / IPv6 的已知 VPN、机房或 VPN 网段、Tor 出口、恶意网段查询。显示来源、命中依据和数据时间。依赖公开免费数据文件，服务端定时在线更新，用户查询在本地完成，无需购买服务或配置第三方密钥。

本次“允许在线 API”按许可而非强制依赖处理：保留现有 RIPEstat / RDAP 在线查询；新风险模块首版只在线下载公开名单。ipapi.is、AbuseIPDB 的免费额度可作为后续独立增强，本次不接入，不为未来提供商预建插件系统。即使不注册任何第三方账号，首版功能也完整可用。

提供网页单 IP 风险面板和独立 JSON API。域名查询沿用现有解析和地址切换，针对当前选中的 IP 展示。批量导出、旧 CLI 摘要、共享人数、住宅代理识别、平台可用性预测、0～100 纯净度分不进入本次实现。

## 已核实的现状

- `lib/geoip/reader.ts` 已读取 City / ASN / GeoCN；`merger.ts` 已输出定位国家和 registered_country。
- `lib/geoip/downloader.ts` 的下载和版本处理绑定 MMDB 与 GitHub Release，不能直接套到文本名单。
- `instrumentation.ts` 已支持 Node 后台初始化、定时更新和出站代理配置。
- `components/ip-info-card.tsx` 是结果集成点；`components/network-intel.tsx` 已有独立请求、取消旧请求和按 IP 隔离状态的模式。
- `/api/health` 以 City 可用决定 HTTP 健康状态；风险模块失败不应导致基础查询退出健康。
- `lib/data/` 已忽略并持久化到 Docker volume，风险文件放其子目录即可。
- 测试采用 `node:test`、`tsx`、mock fetch、React 静态渲染以及生产冒烟测试。
- 现有 mmdb-lib 的公开 API 是 MMDB 读取，不支持文本 CIDR 建库或索引。其内部 IP 解析文件不作为稳定公共依赖。

## 数据源与明确语义

以下更新间隔是本项目的默认策略，不是上游时效承诺。

| 数据集 | 地址 | 本地语义 | 检查间隔 |
| --- | --- | --- | --- |
| Spamhaus DROP IPv4 | https://www.spamhaus.org/drop/drop_v4.json | 已列入恶意网段，保留 CIDR、SBL 编号 | 12 小时 |
| Spamhaus DROP IPv6 | https://www.spamhaus.org/drop/drop_v6.json | 同上 | 12 小时 |
| X4B VPN IPv4 | https://raw.githubusercontent.com/X4BNet/lists_vpn/main/output/vpn/ipv4.txt | 命中已知 VPN 网段 | 24 小时 |
| X4B VPN IPv6 | https://raw.githubusercontent.com/X4BNet/lists_vpn/main/output/vpn/ipv6.txt | 同上 | 24 小时 |
| X4B datacenter IPv4 | https://raw.githubusercontent.com/X4BNet/lists_vpn/main/output/datacenter/ipv4.txt | 命中机房或 VPN 网段；该名单是两者的合集 | 24 小时 |
| X4B datacenter IPv6 | https://raw.githubusercontent.com/X4BNet/lists_vpn/main/output/datacenter/ipv6.txt | 同上 | 24 小时 |
| Tor 出口记录 | https://check.torproject.org/exit-addresses | TorDNSEL 观测到的出口地址和观测时间 | 1 小时 |

2026-10-29 在当前环境实际 GET 以上 7 个地址均返回 200，总计 1,579,046 字节（约 1.51 MiB）。这是本次传输正文大小，不是内存占用承诺。DROP v4/v6 分别含 1,760 / 92 条网络记录；X4B VPN v4/v6 为 10,955 / 641 行，datacenter v4/v6 为 44,451 / 8,011 行；这些数量仅作容量估算，不能硬编码为校验阈值。

格式处理：DROP 是逐行 JSON，末行为 metadata，不是 JSON 数组；X4B 是每行一个 CIDR；Tor 是多行记录，只提取 ExitAddress 及其时间，重复 IP 合并并保留最近观测时间。Tor 首版仅承诺已核实的 IPv4 数据覆盖，IPv6 返回 unsupported，不能返回“不是 Tor”。

归属和条款：保留上游原文件及其中版权信息，页面“数据来源”链接到来源说明。X4B README 说明自身脚本和名单采用 MIT，但上游 IPLocate 数据有 CC BY-SA 4.0 要求；实施时按实际采用文件附带的归属说明保留版权与许可。Spamhaus 按其 DROP 条款使用和署名，不将来源名称当产品背书。名单随部署在线下载，不直接打进镜像或仓库。

首版不接聚合封禁大名单：其不同类别、时间范围和转载来源容易混在一起；也不把邮件发送策略名单当成恶意证据。唯一恶意情报是 DROP，因此对普通扫描、单台被入侵主机和零散滥用的覆盖有限，应在页面明确说明。

## 输出与判断规则

“网络属性”“风险结论”“数据完整性”分开返回。

每个来源匹配状态为 `matched | not_listed | unavailable | unsupported`。matched 只表示名单命中；not_listed 只表示未在该名单发现，不代表不是 VPN 或不是机房。来源另有 `fresh | stale` 时效状态，并记录最近检查、最近成功验证、上游发布时间（存在时）、更新错误。

| 输入证据 | 风险结果 | 显示 |
| --- | --- | --- |
| 有效期内的对应地址族 DROP 命中 | high | 高风险：命中已知恶意网段 |
| 只有过期 DROP 命中 | review | 历史风险记录，待更新确认 |
| 对应地址族 DROP 可用且未过期，未命中 | no_known_evidence | 未发现已收录的恶意网段记录 |
| 对应地址族 DROP 缺失、不可读、或过期且未命中 | unknown | 恶意网段数据不足，暂无法判断 |

- VPN、机房或 Tor 命中本身不提高恶意风险等级，不将同一名单的重复条目累加分数。
- 没有机房记录时，不推断“家庭宽带”。没有 VPN 记录时，不输出“无代理”。
- 高风险命中与其他来源失败可以同时存在：不隐藏证据，也不伪装为全部数据齐全。
- `coverage` 描述本次查询各类别是否有适用数据（complete / partial / unavailable），不代表全球覆盖率或准确率。IPv6 的 Tor unsupported 计入 partial，但不影响 IPv6 DROP 的独立结论。
- 注册国家与定位国家比较直接复用现有 IPInfo，在 UI 输出“一致 / 不一致 / 数据不足”。不把国家不一致纳入恶意评分，不称为已证实的原生或广播 IP。
- BGP、RPKI、PTR、浏览器出口差异保留原有语义，不混进这套风险结论。

首版不提供数值评分。有限名单只能支持上述离散结论；增加随意权重不会增加真实信息。

## 更新、持久化和失效

目录：`lib/data/risk/`。每份来源一个本地快照，快照内一并保存原始正文、来源 URL、ETag/Last-Modified、上游时间、成功检查时间，避免正文和版本信息不同步。快照不包含查询历史或用户 IP。

启动先读取已有快照并构建内存索引；后台立即补齐缺失和到期来源。首个查询不等待下载。每份来源独立更新，单个失败不阻塞其他来源。一个 Node 进程仅保留一个更新任务，定时器在完成后安排下一次，避免重复写同一份文件。

下载使用原生 fetch、超时和现有出站代理配置；支持时使用 ETag / If-Modified-Since。304 更新最近成功验证时间，不谎称上游内容发生变化。200 解析成功并建好索引后写临时快照，再 rename 替换正式文件并切换该来源的内存引用。被中断或格式错误时保留旧快照，记录并显示失败原因。无需文件锁、数据库事务、签名或自建下载代理。

有效的空名单按上游格式处理：如 DROP metadata 明确声明 records=0 可以接受；空白文本或 HTML 错误页不是有效的空名单，不能覆盖旧数据。记录数仅检查上游自带的一致性，不按本次样本数量或跌幅设置固定门槛。

时效策略（本项目约定，可在验收时调整）：DROP 最近成功检查超过 72 小时、X4B 超过 7 天标为 stale。Tor 来源超过 6 小时未成功检查标为 stale，单地址观测超过 24 小时只能展示为历史记录。上游发布时间和本地检查时间分别呈现；上游长期未变不自动等于失效，成功检查也不意味着刚产生新证据。

仅增加 `RISK_AUTO_UPDATE=0` 关闭在线更新，默认启用。间隔保留为代码常量，避免一开始引入大量配置。关闭后仍读取本地快照并正常计算时效。

`GET /api/health` 增加 risk 状态、记录数、检查时间和错误，不改变现有 City 决定的 HTTP 状态。扩展现有 `POST /api/init` 的 `update:true` 操作执行风险更新，沿用 API_TOKEN；无 update 的初始化分支补齐缺失来源，保持原权限和限流规则。主动刷新也遵守各来源最小请求间隔，DROP 不超过每小时一次；自动和手动共享来源更新时间，频繁操作返回 skipped。

## 查询与模块设计

新增 `GET /api/risk?ip=...`，复用 `guarded`（每次计 1）和项目的 IP 输入检查。接受单个公网 IP，不单独解析域名；IPv4-mapped IPv6 统一规范化为 IPv4 后再检查私有/保留范围和查询。

- 无效 IP / 私有或保留 IP：400，给出具体原因。
- 有效公网 IP：200，携带各来源结果和 unknown/partial 等数据状态；名单尚未加载属于可表达的运行状态。
- 程序异常：500，保留服务端诊断。
- 首版统一 `Cache-Control: no-store`。数据已常驻内存，无须再增加结果缓存，也避免名单删除后旧结论继续出现在 HTTP 缓存中。
- GET 仅本地查询，不能因为每次访问触发外部请求。后台更新与查询分离。

响应字段约定：`ip`（规范化地址）、`queriedAt`、`assessment: { level, reasons }`、`coverage`、`signals`、`sources`。signals 按 vpn / hostingOrVpn / tor / maliciousNetwork 返回匹配状态和证据；证据包含来源 ID、命中 CIDR 或出口 IP、DROP 的 SBL 编号、观测时间（存在时）。sources 提供各份快照的可用性和时效。不要把 unavailable 转成 false。

预计模块：

| 文件 | 职责 |
| --- | --- |
| `lib/risk/types.ts` | 来源状态、证据和响应类型 |
| `lib/risk/sources.ts` | 7 个固定来源、刷新策略、各格式解析 |
| `lib/risk/matcher.ts` | IPv4/IPv6 规范化、CIDR 索引与匹配 |
| `lib/risk/database.ts` | 快照加载、更新、索引切换、状态查询 |
| `lib/risk/assessment.ts` | 根据证据与时效生成结论的纯函数 |
| `app/api/risk/route.ts` | 输入检查、限流、本地查询与响应 |
| `components/ip-risk.tsx` | 独立加载并展示结果、来源和错误 |

IP 解析计划引入一个直接依赖 ipaddr.js（实施时锁定实际版本并核对类型），使用其公开的 IPv4/IPv6/CIDR/映射地址 API；不使用 mmdb-lib 内部模块，不自行实现 IPv6 解析。来源数据按地址族和实际出现的前缀长度分组，用网络地址作 Map 键；每次只查相应前缀掩码，保留重叠前缀的原始证据。Tor 使用规范化 IP 的 Map。这样不展开网段、不逐条扫描数万条记录、不额外转换成 MMDB，也不需要 Redis/PostgreSQL。

## 页面行为

在现有结果页基础摘要下新增“IP 风险信息”，位于详细地理/网络信息之前。公网上网出口和手动查询均支持，内网地址不发起请求。

主要展示四类内容：

1. 风险结论及依据；未命中文案只针对已检查的名单，不显示“安全”或“纯净”。
2. 网络属性：已知 VPN 网段、机房或 VPN 网段、已观测 Tor 出口，以及未收录/不支持状态。
3. 注册与定位国家是否一致，注明只是数据对比。
4. 可展开的来源列表：命中网段、上游说明链接、检查/观测时间、过期和错误信息。

复用现有 detail-section、detail-row、intel-badge 样式。独立请求不阻塞地图和位置结果；切换 IP、IPv4/IPv6、域名地址或浏览器历史时取消旧请求，并核对结果归属，不能把 A 地址的风险显示到 B 地址。只有网页出口检测仍使用原有的浏览器探测流程。

## 实施顺序

分为 7 个小任务，详见 todo.md：

1. DROP 解析与可用快照查询核心。
2. 端到端接通 DROP 的 API 和页面。
3. 后台更新、持久化与失败恢复。
4. 增加 VPN、hostingOrVpn、Tor 属性。
5. 补齐国家对比、来源详情与页面各种状态。
6. 集成健康检查、手动更新与部署文档。
7. 完整验证和证据记录。

不做横向“大框架先行”。完成第 2 项即可查询已有本地 DROP 快照，完成第 3 项可自动补齐和更新。后续逐个增加来源。

## 验收与测试

- 地址匹配：IPv4/IPv6 压缩形式、映射地址、网段首尾、网段外相邻地址、重叠和重复记录。
- 数据解析：DROP metadata、合法空名单、空白/HTML/损坏行、Tor 多出口与重复时间；不以真实地址的当前命中结果作为永久测试断言。
- 更新：200/304、超时/HTTP 失败、旧快照保留、中断重启、成功删除旧条目、来源独立恢复、自动/手动最小请求间隔。
- 语义：VPN/机房/Tor 不触发恶意高风险；缺失/过期/unsupported 不显示 false 或安全；IPv6 风险与 Tor 覆盖独立。
- API：200/400/429/500、no-store、每次查询不出站、City 不可用不阻止已有风险库查询。
- UI：手机/桌面、明暗主题、加载/失败/空数据/部分过期、快速切换 IP 不串结果；静态渲染不能替代真实浏览器验证。
- 性能目标：约 7 万条网络记录加 Tor 地址的热查询 p95 ≤10ms，新增稳态 RSS 目标 ≤32MiB；在同一 Node 24 环境、固定可复现查询集合上测量，同时报告刷新峰值。目标尚未测量，不是现有性能承诺。
- 实施后运行 `pnpm test:unit`、`pnpm typecheck`、`pnpm lint`、`pnpm build`、`pnpm test`，并进行真实浏览器流程验证。仅改计划文件时不运行产品测试。
- 来源下载验证与风险效果验证分开：本次只确认可访问、格式和数量。后续抽样核对上游名单不能用于宣称总体识别准确率。

## 依据

- Spamhaus DROP 产品与下载说明：https://www.spamhaus.org/blocklists/do-not-route-or-peer/
- Spamhaus DROP 使用条款：https://www.spamhaus.org/blocklists/drop-fair-use-policy/
- X4B 源文件、格式和许可证说明：https://github.com/X4BNet/lists_vpn
- Tor 官方出口服务：https://check.torproject.org/api/bulk
- ipaddr.js 官方 API：https://github.com/whitequark/ipaddr.js
- 免费 API 后续候选：https://ipapi.is/developers.html 、https://docs.abuseipdb.com/

首版没有阻塞设计的待定项。数据源识别率、索引内存、部署环境连接耗时需在实施验收时测量。实现结果见 [实施报告](../docs/verification/ip-risk-2026-10-29.md)。业务代码已修改，未部署线上。
