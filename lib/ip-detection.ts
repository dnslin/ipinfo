import type { NextRequest } from "next/server";

// 代理检测结果接口
export interface ProxyDetectionResult {
  headerIP: string | null;
  domesticIP: string | null;
  foreignIP: string | null;
  isUsingProxy: boolean;
  proxyType: "direct" | "domestic" | "foreign" | "mixed" | "unknown";
  confidence: number; // 出口比较证据强度，不是代理使用概率
  errors: string[]; // 探测失败或无法比较的原因
  detectionTime: number; // 检测耗时(ms)
}

// 外部IP检测源配置
export interface IPDetectionSource {
  name: string;
  url: string;
  parser: (response: string) => string | null;
  timeout: number;
}

// IPv6 交给浏览器与服务端共有的 URL 解析器处理压缩和映射格式。
export function detectIPVersion(ip: string): "IPv4" | "IPv6" | "invalid" {
  if (typeof ip !== "string") return "invalid";
  const cleanIP = ip.trim();
  const ipv4Regex = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])$/;
  if (ipv4Regex.test(cleanIP)) return "IPv4";
  if (!cleanIP.includes(":") || !/^[0-9a-fA-F:.]+$/.test(cleanIP)) return "invalid";
  try {
    new URL(`http://[${cleanIP}]/`);
    return "IPv6";
  } catch {
    return "invalid";
  }
}

// 仅在入口已覆盖该请求头且源站只允许入口连接时配置 CLIENT_IP_HEADER。
export function getClientIP(request: NextRequest): string | null {
  const header = process.env.CLIENT_IP_HEADER?.trim();
  if (!header || !/^[!#$%&'*+.^_`|~a-zA-Z0-9-]+$/.test(header)) return null;
  return normalizeIP(request.headers.get(header));
}

// 验证IP地址格式
export function isValidIP(ip: string): boolean {
  return detectIPVersion(ip) !== "invalid";
}

// 私有IP检查结果接口
export interface PrivateIPCheckResult {
  isPrivate: boolean;
  type: string;
  message: string;
  description: string;
}

// 检查IPv4地址是否为私有或不可达地址
function checkPrivateIPv4(ip: string): PrivateIPCheckResult {
  const parts = ip.split(".").map(Number);
  const [a, b, c, d] = parts;

  // 私有地址（RFC1918）
  if (a === 10) {
    return {
      isPrivate: true,
      type: "private_rfc1918",
      message: "这是一个私有IP地址（RFC1918）",
      description:
        "10.0.0.0/8 网段是为私有网络保留的地址，无法查询其公网地理位置信息。这类地址通常用于企业内网、家庭网络等私有环境。",
    };
  }

  if (a === 172 && b >= 16 && b <= 31) {
    return {
      isPrivate: true,
      type: "private_rfc1918",
      message: "这是一个私有IP地址（RFC1918）",
      description:
        "172.16.0.0/12 网段是为私有网络保留的地址，无法查询其公网地理位置信息。这类地址通常用于企业内网等私有环境。",
    };
  }

  if (a === 192 && b === 168) {
    return {
      isPrivate: true,
      type: "private_rfc1918",
      message: "这是一个私有IP地址（RFC1918）",
      description:
        "192.168.0.0/16 网段是为私有网络保留的地址，无法查询其公网地理位置信息。这类地址最常用于家庭路由器和小型办公网络。",
    };
  }

  // 回环地址
  if (a === 127) {
    return {
      isPrivate: true,
      type: "loopback",
      message: "这是一个回环地址",
      description:
        "127.0.0.0/8 网段是回环地址，指向本机自身，无法查询地理位置信息。最常见的是 127.0.0.1（localhost）。",
    };
  }

  // 链路本地地址（APIPA）
  if (a === 169 && b === 254) {
    return {
      isPrivate: true,
      type: "link_local",
      message: "这是一个链路本地地址（APIPA）",
      description:
        "169.254.0.0/16 网段是自动私有IP地址（APIPA），当设备无法获取DHCP地址时自动分配，无法查询地理位置信息。",
    };
  }

  // 共享地址空间（CGNAT, RFC6598）
  if (a === 100 && b >= 64 && b <= 127) {
    return {
      isPrivate: true,
      type: "shared_cgnat",
      message: "这是一个共享地址空间（CGNAT）",
      description:
        "100.64.0.0/10 网段是运营商级NAT（CGNAT）使用的共享地址空间，无法查询准确的地理位置信息。",
    };
  }

  // 多播地址
  if (a >= 224 && a <= 239) {
    return {
      isPrivate: true,
      type: "multicast",
      message: "这是一个多播地址",
      description:
        "224.0.0.0/4 网段是多播地址，用于一对多的网络通信，无法查询地理位置信息。",
    };
  }

  // 保留地址（除广播地址）
  if (a >= 240 && !(a === 255 && b === 255 && c === 255 && d === 255)) {
    return {
      isPrivate: true,
      type: "reserved",
      message: "这是一个保留地址",
      description:
        "240.0.0.0/4 网段是为未来使用保留的地址，无法查询地理位置信息。",
    };
  }

  // 广播地址
  if (a === 255 && b === 255 && c === 255 && d === 255) {
    return {
      isPrivate: true,
      type: "broadcast",
      message: "这是广播地址",
      description:
        "255.255.255.255 是有限广播地址，用于向本地网络中的所有设备发送数据，无法查询地理位置信息。",
    };
  }

  // 0.0.0.0 特殊地址
  if (a === 0 && b === 0 && c === 0 && d === 0) {
    return {
      isPrivate: true,
      type: "unspecified",
      message: "这是未指定地址",
      description:
        '0.0.0.0 是未指定地址，通常表示"本机上的任意地址"，无法查询地理位置信息。',
    };
  }

  return {
    isPrivate: false,
    type: "public",
    message: "",
    description: "",
  };
}

// 检查IPv6地址是否为私有或不可达地址
function checkPrivateIPv6(ip: string): PrivateIPCheckResult {
  const normalizedIP = new URL(`http://[${ip.trim()}]/`).hostname.slice(1, -1);
  const firstWord = parseInt(normalizedIP.split(":")[0] || "0", 16);

  if (normalizedIP.startsWith("::ffff:")) {
    const words = normalizedIP.slice(7).split(":").map((word) => parseInt(word, 16));
    const ipv4 = [words[0] >> 8, words[0] & 255, words[1] >> 8, words[1] & 255].join(".");
    return checkPrivateIPv4(ipv4);
  }

  // 回环地址
  if (normalizedIP === "::1") {
    return {
      isPrivate: true,
      type: "loopback",
      message: "这是IPv6回环地址",
      description:
        "::1 是IPv6的回环地址，等同于IPv4的127.0.0.1，指向本机自身，无法查询地理位置信息。",
    };
  }

  // 未指定地址
  if (normalizedIP === "::" || normalizedIP === "0:0:0:0:0:0:0:0") {
    return {
      isPrivate: true,
      type: "unspecified",
      message: "这是IPv6未指定地址",
      description:
        ":: 是IPv6的未指定地址，等同于IPv4的0.0.0.0，无法查询地理位置信息。",
    };
  }

  // 链路本地地址
  if ((firstWord & 0xffc0) === 0xfe80) {
    return {
      isPrivate: true,
      type: "link_local",
      message: "这是IPv6链路本地地址",
      description:
        "fe80::/10 网段是IPv6链路本地地址，仅在本地网络链路内有效，无法查询地理位置信息。",
    };
  }

  // 唯一本地地址（ULA）
  if ((firstWord & 0xfe00) === 0xfc00) {
    return {
      isPrivate: true,
      type: "unique_local",
      message: "这是IPv6唯一本地地址（ULA）",
      description:
        "fc00::/7 网段是IPv6唯一本地地址，类似于IPv4的私有地址，用于私有网络，无法查询地理位置信息。",
    };
  }

  // 多播地址
  if (normalizedIP.startsWith("ff")) {
    return {
      isPrivate: true,
      type: "multicast",
      message: "这是IPv6多播地址",
      description:
        "ff00::/8 网段是IPv6多播地址，用于一对多的网络通信，无法查询地理位置信息。",
    };
  }

  return {
    isPrivate: false,
    type: "public",
    message: "",
    description: "",
  };
}

// 检查IP地址是否为私有或不可达地址
export function checkPrivateIP(ip: string): PrivateIPCheckResult {
  const version = detectIPVersion(ip);

  if (version === "invalid") {
    return {
      isPrivate: true,
      type: "invalid",
      message: "IP地址格式无效",
      description: "请输入有效的IPv4或IPv6地址格式。",
    };
  }

  if (version === "IPv4") {
    return checkPrivateIPv4(ip);
  } else {
    return checkPrivateIPv6(ip);
  }
}

// 判断是否为私有/内网IP
export function isPrivateIP(ip: string): boolean {
  return checkPrivateIP(ip).isPrivate;
}

// 外部IP检测源配置
export const IP_DETECTION_SOURCES: IPDetectionSource[] = [
  {
    name: "国内源(IPIP.NET)",
    url: "https://myip.ipip.net/",
    parser: (response: string) => {
      // 解析格式：当前 IP：14.118.135.203  来自于：中国 广东 中山  电信
      const match = response.match(/当前 IP：(\d+\.\d+\.\d+\.\d+)/);
      return match ? match[1] : null;
    },
    timeout: 5000,
  },
  {
    name: "国外源(IPINFO.IO)",
    url: "https://ipinfo.io/ip",
    parser: (response: string) => {
      // 返回纯IP地址
      const ip = response.trim();
      return detectIPVersion(ip) !== "invalid" ? ip : null;
    },
    timeout: 5000,
  },
];

// 入口身份及浏览器样本共用相同的 IPv6 和映射地址表示。
export function normalizeIP(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let ip = value.trim();
  const version = detectIPVersion(ip);
  if (version === "invalid") return null;
  if (version === "IPv6") {
    ip = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
    const mapped = ip.match(/^::ffff:([0-9a-f]+):([0-9a-f]+)$/);
    if (mapped) {
      const high = parseInt(mapped[1], 16);
      const low = parseInt(mapped[2], 16);
      ip = [high >> 8, high & 255, low >> 8, low & 255].join(".");
    }
  }
  return ip;
}

export function normalizePublicIP(value: unknown): string | null {
  const ip = normalizeIP(value);
  return ip && !isPrivateIP(ip) ? ip : null;
}

export const PROXY_TYPE_LABELS: Record<ProxyDetectionResult["proxyType"], string> = {
  direct: "未发现出口差异",
  domestic: "国内探测路径出口不同",
  foreign: "国外探测路径出口不同",
  mixed: "多条路径出口不同",
  unknown: "暂无法判断",
};

function analyzeProxyType(
  headerIP: string | null,
  domesticIP: string | null,
  foreignIP: string | null,
  errors: string[],
): Pick<ProxyDetectionResult, "proxyType" | "confidence"> {
  if (!headerIP || !domesticIP || !foreignIP) {
    errors.push("探测结果不完整，无法比较三条访问路径");
    return { proxyType: "unknown", confidence: 0 };
  }
  const versions = [headerIP, domesticIP, foreignIP].map(detectIPVersion);
  if (!versions.every((version) => version === versions[0])) {
    errors.push("探测结果同时包含 IPv4 和 IPv6，不能把不同协议的出口差异判断为代理");
    return { proxyType: "unknown", confidence: 0 };
  }
  if (headerIP === domesticIP && headerIP === foreignIP) return { proxyType: "direct", confidence: 0.9 };
  if (headerIP === domesticIP) return { proxyType: "foreign", confidence: 0.8 };
  if (headerIP === foreignIP) return { proxyType: "domestic", confidence: 0.8 };
  return { proxyType: "mixed", confidence: 0.7 };
}

function proxyResult(
  headerIP: string | null,
  domesticIP: string | null,
  foreignIP: string | null,
  errors: string[],
  startTime: number,
): ProxyDetectionResult {
  const normalizedHeader = normalizePublicIP(headerIP);
  if (!normalizedHeader) errors.push("本站未获取到当前连接的有效公网 IP");
  const { proxyType, confidence } = analyzeProxyType(normalizedHeader, domesticIP, foreignIP, errors);
  return {
    headerIP: normalizedHeader,
    domesticIP,
    foreignIP,
    // 仅表示观察到同协议出口差异，不能确认代理类型或排除全局代理。
    isUsingProxy: proxyType !== "direct" && proxyType !== "unknown",
    proxyType,
    confidence,
    errors,
    detectionTime: Date.now() - startTime,
  };
}

// 服务端只能看到本站连接；外部出口必须由访问者的浏览器采样。
export function detectProxy(
  request?: NextRequest,
  samples?: { domesticIP: string | null; foreignIP: string | null },
): ProxyDetectionResult {
  const errors = samples ? [] : ["请由浏览器请求国内和国外探测源，再提交 domesticIP 与 foreignIP；服务器出口不代表访问者出口"];
  return proxyResult(
    request ? getClientIP(request) : null,
    samples?.domesticIP ?? null,
    samples?.foreignIP ?? null,
    errors,
    Date.now(),
  );
}

// 请求在浏览器里执行，采样到的才是访问者到各目标的出口。
export async function detectProxyClient(headerIP: string | null = null): Promise<ProxyDetectionResult> {
  const startTime = Date.now();
  const errors: string[] = [];
  const [domesticIP, foreignIP] = await Promise.all(IP_DETECTION_SOURCES.map(async (source) => {
    try {
      const response = await fetch(source.url, {
        cache: "no-store",
        signal: AbortSignal.timeout(source.timeout),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      const ip = normalizePublicIP(source.parser(await response.text()));
      if (!ip) throw new Error("响应未包含有效公网 IP");
      return ip;
    } catch (error) {
      const message = `${source.name} 获取失败: ${error instanceof Error ? error.message : "未知错误"}`;
      errors.push(message);
      console.warn(message);
      return null;
    }
  }));
  return proxyResult(headerIP, domesticIP, foreignIP, errors, startTime);
}
