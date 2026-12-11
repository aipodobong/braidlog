// Validates URLs before they are used for outbound HTTP requests.

export interface UrlCheck {
  ok: boolean;
  reason?: "bad_url" | "bad_scheme" | "credentials" | "bad_port" | "private_host";
}

function isBlockedIpv4(address: string): boolean {
  const parts = address.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d+$/.test(part))) return false;

  const octets = parts.map(Number);
  if (octets.some((octet) => octet < 0 || octet > 255)) return false;

  const [a, b, c] = octets;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function parseIpv6Words(address: string): number[] | undefined {
  const halves = address.split("::");
  if (halves.length > 2) return undefined;

  const parseHalf = (half: string): number[] | undefined => {
    if (half === "") return [];
    const words: number[] = [];
    for (const part of half.split(":")) {
      if (part.includes(".")) {
        if (part !== half.split(":").at(-1) || !isValidIpv4(part)) return undefined;
        const octets = part.split(".").map(Number);
        words.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[\da-fA-F]{1,4}$/.test(part)) return undefined;
        words.push(parseInt(part, 16));
      }
    }
    return words;
  };

  const left = parseHalf(halves[0]);
  const right = parseHalf(halves[1] ?? "");
  if (!left || !right) return undefined;
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return undefined;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function isValidIpv4(address: string): boolean {
  const parts = address.split(".");
  return parts.length === 4 && parts.every((part) => /^\d+$/.test(part) && Number(part) <= 255);
}

function isBlockedIpv6(address: string): boolean {
  const words = parseIpv6Words(address);
  if (!words) return false;

  // IPv4-compatible and loopback forms are local; mapped and NAT64 forms need
  // the same IPv4 range checks as a direct IPv4 URL.
  if (words.slice(0, 7).every((word) => word === 0)) {
    if (words[7] === 0 || words[7] === 1) return true;
    return isBlockedIpv4(`${words[6] >> 8}.${words[6] & 255}.${words[7] >> 8}.${words[7] & 255}`);
  }
  if ((words[0] & 0xfe00) === 0xfc00) return true;
  if ((words[0] & 0xffc0) === 0xfe80) return true;
  if (words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff) {
    return isBlockedIpv4(`${words[6] >> 8}.${words[6] & 255}.${words[7] >> 8}.${words[7] & 255}`);
  }
  if (words[0] === 0x64 && words[1] === 0xff9b && words.slice(2, 6).every((word) => word === 0)) {
    return isBlockedIpv4(`${words[6] >> 8}.${words[6] & 255}.${words[7] >> 8}.${words[7] & 255}`);
  }
  return false;
}

export function checkPublicHttpUrl(raw: string): UrlCheck {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "bad_url" };
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: "bad_scheme" };
  if (url.username !== "" || url.password !== "") return { ok: false, reason: "credentials" };
  if (url.port !== "" && url.port !== "80" && url.port !== "443") return { ok: false, reason: "bad_port" };

  // URL canonicalizes legacy numeric IPv4 spellings (hex, octal and shortened
  // forms) into dotted decimal, so the range check below catches them too.
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (hostname === "") return { ok: false, reason: "bad_url" };

  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".home.arpa") ||
    hostname === "localtest.me" ||
    hostname.endsWith(".localtest.me") ||
    hostname.endsWith(".nip.io") ||
    hostname.endsWith(".sslip.io") ||
    hostname.endsWith(".xip.io") ||
    hostname === "metadata.google.internal" ||
    hostname === "metadata.goog"
  ) {
    return { ok: false, reason: "private_host" };
  }

  const ipv6 = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  if (ipv6.includes(":")) {
    if (isBlockedIpv6(ipv6)) return { ok: false, reason: "private_host" };
  } else if (isBlockedIpv4(hostname)) {
    return { ok: false, reason: "private_host" };
  } else if (hostname.split(".").every((label) => /^(?:\d+|0x[\da-f]+)$/i.test(label))) {
    // Numeric-looking hosts that aren't a valid dotted quad can still be
    // interpreted as an IP literal by URL parsers, so fail closed.
    return { ok: false, reason: "private_host" };
  }

  return { ok: true };
}
