# ipinfo 安全审计

2026-12-02，`codex/local-ip-risk`。基线提交 `7d528c355e14758e3d3798c0179bc812380e336e`，含运行时实际存在的未提交和未跟踪改动。

公开部署先处理来源地址和地图缓存。这两处都在正常的匿名访问路径上。版本维护可并行进行，当前项目锁定的 Next.js 16.4.3 早于 11 月安全修订版 16.4.5。审计按当前源码和仓库部署配置确认 6 项中风险、3 项低风险。实际生产网络配置会改变其中多项的暴露程度。

## 发现与修复顺序

| 编号 | 严重性 | 触发条件、后果 | 修复与验收要点 | 源码位置 |
| --- | --- | --- | --- | --- |
| S1 | 中 | 应用直接可达，或入口仅按 README 示例覆盖部分转发头时，客户端可影响 `getClientIP` 的选择，改变限流桶及回显结果。强制更新的 Token 单独校验。 | 只接受一个由可信入口覆盖的身份字段，并限制谁能连接源站。验证经入口访问时身份稳定，来自同一客户端的请求共用额度。 | `lib/ip-detection.ts:75`、`lib/api-guard.ts:77`、`README.md:74`、`docker-compose.yml:7` |
| S2 | 中 | 匿名地图接口可访问上游时，不同合法瓦片各占一个磁盘文件。本地只合并相同瓦片的在途请求，没有总字节预算或全局并发上限；长期未再访问的过期文件继续占空间。共享磁盘上的其他写入也会受影响。 | 给缓存设总字节预算或独立卷配额并淘汰旧项，限制缓存未命中的并发与频率。保留浏览器正常平移和缩放所需的并发。 | `app/api/map/[z]/[x]/[y]/route.ts:15`、`lib/map-tiles.ts:68`、`lib/map-tiles.ts:86`、`Dockerfile:32` |
| S3 | 中，依赖构建环境 | 本地目录构建时，`.env*` 在 Docker 上下文里并进入 builder。远程构建器或共享缓存扩大可读取范围。Next 的 standalone 构建还会复制已加载的 `.env`、`.env.production`，运行阶段又复制 standalone。当前工作目录存在被 Git 忽略的 `.env.local`；现有 standalone 中未发现环境文件，发布镜像是否含凭据未知。 | 将 `.env*`、`.next`、`data/` 排除出构建上下文，运行时注入凭据。可用无敏感值的标记文件检查最终镜像与构建上下文。 | `.dockerignore:3`、`Dockerfile:10`、`Dockerfile:26`、已安装 `next/dist/build/index.js:321` |
| S4 | 中 | 未配置 `API_TOKEN` 时，普通 `POST /api/init` 可以补库。即使数据库健康，它也会重新打开 GeoIP 库并清空查询缓存。并行请求可合并，依次到达的请求会重复产生 I/O。 | 数据未变化时直接返回就绪状态；仅在新增或替换数据库后刷新对应 reader。保留需 Token 的强制更新路径。 | `app/api/init/route.ts:22`、`app/api/init/route.ts:43`、`lib/geoip/startup-check.ts:58`、`lib/geoip/reader.ts:31` |
| S5 | 中，依赖上游异常 | 风险模块可并行下载七份固定来源的名单，将正文完整读入，再解析、建立索引和序列化。GeoIP 将响应写入磁盘后整文件读入内存。超时限制持续时间，无法限制实际写入或解码后的字节数。异常大或被篡改的上游响应会给服务带来磁盘、内存或事件循环压力。 | 实际读取时按来源限制字节数和记录数，限制同时下载数。超限清理临时文件并继续使用最近一次有效快照。 | `lib/risk/database.ts:124`、`lib/risk/database.ts:167`、`lib/geoip/downloader.ts:169` |
| S6 | 中 | 浏览器直接给出公网 `host` ICE 候选时，WebRTC 检测把它列入“本机内网地址”。若没有单独的反射候选，页面还会显示“未暴露公网地址”。直连公网 IPv6 时可满足这一条件。 | 归一化候选地址，对 `host` 的字面 IP 判断其是否公网可路由；分别表示私网、mDNS 和中继。验收时覆盖公网 host 独立出现的结果。 | `lib/webrtc.ts:32`、`components/webrtc-result.tsx:7`、`components/webrtc-result.tsx:30` |
| S7 | 低 | 粘贴带路径、查询参数或片段的完整 URL 时，站点只需域名就能查询，却将原始字符串 POST 到服务端，成功后写入可分享的 `?q=` 和浏览器历史。临时签名、私人路径等可能随分享、刷新或同源请求进一步传播。 | 在浏览器提交前提取规范主机名；单次查询、批量请求、历史链接分别核对，确保只保留查询目标。 | `lib/domain.ts:8`、`components/ip-query-form.tsx:50`、`lib/store.ts:136`、`lib/store.ts:164` |
| S8 | 低 | 风险快照读取错误时，状态包含本地绝对路径。该状态经健康、初始化状态和普通风险查询返回；部分网络错误还包含连接地址与端口。披露发生在错误状态。 | 公开返回稳定的错误码、来源标识和可用性，详细路径和网络诊断写入运维日志。 | `lib/risk/database.ts:73`、`lib/risk/database.ts:95`、`lib/risk/database.ts:117`、`app/api/health/route.ts:21`、`lib/network.ts:26` |
| S9 | 低，依赖分域 DNS | 默认解析器使用系统 DNS。对于校验允许的普通域名，只有私有记录和没有记录返回不同错误码。若部署使用分域 DNS，已知候选名称的访客可判断该名称是否有内部记录。 | 公网查询使用仅能看到公开数据的解析器；需隐藏内部名称存在性时，合并此类公开错误。 | `lib/dns.ts:21`、`lib/dns.ts:53`、`lib/lookup.ts:35`、`app/api/query/route.ts:11` |

S5 的风险名单路径及 S8 的风险状态路径来自当前未提交功能。S1、S2、S6、S7 在基线提交中已存在。S4 涉及既有的 GeoIP 重载与本次新增的风险补库。没有向线上实例发起验证流量，磁盘耗尽、进程终止和真实凭据外泄均未作为实际事故计数。

## 依赖、发布与现有保护

- `next@16.4.3` 落在更新后的 GHSA-7qx7-33qx-rqx2 版本范围内。Next.js 在 16.4.5 修复该公告。同一批公告还覆盖缓存、Edge Cookie 和原样转发响应的特定场景。源码未见 `next/image` 的远程图片来源或可控 SVG 上传入口，也未见这些缓存和 Edge 使用方式；地图会重建响应并仅保留指定头。建议升级到包含该修复的受支持版本，同步 `eslint-config-next`。这是依赖版本命中，项目级可利用性尚未证实。[官方发布说明](https://nextjs.org/blog/november-2026-security-release) · [更新后的公告详情](https://github.com/advisories/GHSA-7qx7-33qx-rqx2)
- `minimatch@10.2.6` 命中 GHSA-g3hv-75wg-m249。锁文件中对应调用链来自 TypeScript ESLint，受查调用只设置 `dot`，采用默认优化级别 1。公告条件是非可信 glob 与优化级别至少 2。作为开发依赖随上游更新。[公告详情](https://github.com/advisories/GHSA-g3hv-75wg-m249)
- 锁文件的 `packages` 段有 502 个包版本条目，502 个均带完整性摘要。npm 批量公告端点 DNS 解析失败，未取得全量依赖漏洞清单。版本摘要可核对下载内容，不能证明版本没有已知漏洞。
- Actions 的 Docker 和 Release 作业分别有包或内容写权限，使用可移动的 action 标签。建议在 `.github/workflows/build.yml` 顶层明确 `contents: read`，保留必要的作业例外，将发布路径所用 action 固定到完整提交 SHA。Docker 运行阶段已有非 root 用户，PR 不登录、不推送镜像。
- 检查了当前 Git 跟踪文件以及 529 个可达的历史 Git blob。私钥、GitHub、AWS、npm 等已识别格式未命中；通用凭据赋值匹配到测试夹具。该检查未覆盖任意格式的秘密或实际部署中的凭据。
- 强制更新在令牌未配置时拒绝执行。普通风险查询与健康检查不会自行下载风险名单。固定上游、地址及坐标校验、原子替换和旧快照保留均在当前源码中可追踪。对客户端还检查了渲染、CSV、浏览器存储及外部请求；双栈回显是默认的第三方通信，STUN 检测由用户点击发起。

## 审计边界

清点到 133 个 Git 已跟踪或未被忽略的文件。审查涵盖 11 个 Route Handler、Next Proxy、28 个组件、GeoIP 与风险更新、DNS/BGP/RDAP、地图、客户端存储与外发、Docker、CI 和锁文件。对 Next 行为另查了本地安装版本的文档与实现。`/api/query`、`/api/init` 会在限流或鉴权前解析请求体；当前适用的 Next Proxy 默认最多缓冲 10 MB，有额外成本，未计为无限请求体漏洞。

生产入口的可信代理设置、线上 DNS 视图、已发布 Linux 镜像、仓库远端保护规则及 CDN 缓存策略均未实测。与来源地址、候选类型、构建上下文有关的规则分别参见 [MDN 转发头文档](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Forwarded-For)、[RFC 8445 §5.1.3](https://www.rfc-editor.org/rfc/rfc8445.html#section-5.1.3)、[Docker 构建上下文](https://docs.docker.com/build/concepts/context/)。
