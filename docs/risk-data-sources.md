# 风险数据来源与许可

风险模块将原始名单和来源 URL 存在本地快照中。内存索引会规范化 CIDR、合并重复记录，Tor 地址保留最近观测时间。这些处理不改变来源对网络用途或恶意记录的分类。

## Spamhaus DROP

- 来源：https://www.spamhaus.org/blocklists/do-not-route-or-peer/
- 使用条款：https://www.spamhaus.org/blocklists/drop-fair-use-policy/
- IPv4：https://www.spamhaus.org/drop/drop_v4.json
- IPv6：https://www.spamhaus.org/drop/drop_v6.json

快照保留上游 metadata、发布时间和版权文字；界面显示来源署名。DROP 是恶意网段数据，覆盖范围有限；未命中不等于没有滥用历史。此项目与数据源没有合作或背书关系。

## X4B VPN 与 Datacenter 名单

- 来源与许可：https://github.com/X4BNet/lists_vpn
- 上游 ASN 数据：https://github.com/iplocate/ip-address-databases/tree/main/ip-to-asn
- IP address data powered by IPLocate.io：https://www.iplocate.io/
- 上游许可 CC BY-SA 4.0：https://creativecommons.org/licenses/by-sa/4.0/

VPN 名单表示已知 VPN 网段；Datacenter 名单包含机房和 VPN 两类，不能把每条记录解释为纯机房。X4B README 将其脚本、整理的输入和生成名单标为 MIT，同时要求保留上游数据许可。本项目的快照保留原始数据，索引仅作地址规范化和去重。再次分发数据或衍生数据时，应一并遵守相应上游条款。

X4B MIT 许可原文：

```text
MIT License

Copyright (c) 2026 X4B (Mathew Heard)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Tor Project

- 服务说明：https://check.torproject.org/api/bulk
- TorDNSEL 出口观测：https://check.torproject.org/exit-addresses

只将已观测的出口地址作为 Tor 属性。没有匹配不能证明没有使用 Tor；本版本不承诺此来源的 IPv6 覆盖，因此 IPv6 查询返回 unsupported。Tor 标签不构成恶意行为证据。
