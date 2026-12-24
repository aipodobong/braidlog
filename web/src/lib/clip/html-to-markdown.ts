export interface HtmlClipResult {
  markdown: string;
  imageSources: string[];
}

interface ConverterModules {
  DOMPurify: typeof import("dompurify").default;
  TurndownService: typeof import("turndown").default;
}

/** An image source a note may keep: http(s), protocol-relative, a same-origin path, or an inline raster data URI. */
const SAFE_IMAGE_SOURCE = /^(?:https?:\/\/|\/\/(?!\/)|\/(?!\/)|data:image\/(?:png|jpe?g|gif|webp|avif);base64,)/i;

/** `//host/x.jpg` borrows the page's scheme; on this https app that means https. */
function normalizeImageSource(value: string): string {
  const raw = value.trim();
  return raw.startsWith("//") ? `https:${raw}` : raw;
}

/** First (or widest, when a `w`/`x` descriptor is present) candidate of a `srcset` attribute. */
function pickFromSrcset(srcset: string | null): string | null {
  if (!srcset) return null;
  let bestUrl = "";
  let bestScore = -1;
  for (const part of srcset.split(/,\s+(?=\S)/)) {
    const [urlPart, descriptor = ""] = part.trim().split(/\s+/, 2);
    if (!urlPart) continue;
    const score = parseFloat(descriptor) || 1;
    if (score > bestScore) {
      bestScore = score;
      bestUrl = urlPart;
    }
  }
  const normalized = bestUrl ? normalizeImageSource(bestUrl) : null;
  return normalized && SAFE_IMAGE_SOURCE.test(normalized) ? normalized : null;
}

function pickImageSource(image: Element): string | null {
  for (const attribute of ["src", "data-src", "data-original"]) {
    const raw = (image.getAttribute(attribute) ?? "").trim();
    if (!raw) continue;
    const value = normalizeImageSource(raw);
    // A root-relative path (`/images/a.jpg`) belongs to the page that copied it, not to Braidlog;
    // only protocol-relative and absolute sources mean anything here.
    if (/^\//.test(value) && !/^\/\//.test(value)) continue;
    if (SAFE_IMAGE_SOURCE.test(value)) return value;
  }
  // Responsive images: the clipboard often keeps only `srcset`. Take the widest candidate.
  return pickFromSrcset(image.getAttribute("srcset"));
}

let converterModulesPromise: Promise<ConverterModules> | undefined;

function loadConverterModules(): Promise<ConverterModules> {
  // Lazy loading keeps the sanitizer and converter out of the first paint bundle.
  converterModulesPromise ??= Promise.all([import("dompurify"), import("turndown")]).then(
    ([dompurifyModule, turndownModule]) => ({
      DOMPurify: dompurifyModule.default,
      TurndownService: turndownModule.default,
    }),
  );
  return converterModulesPromise;
}

export async function convertHtmlToMarkdown(rawHtml: string): Promise<HtmlClipResult> {
  if (typeof window === "undefined" || typeof DOMParser === "undefined") {
    return { markdown: rawHtml.trim(), imageSources: [] };
  }

  const { DOMPurify, TurndownService } = await loadConverterModules();
  const sanitizedHtml = DOMPurify.sanitize(rawHtml, {
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form", "input", "button"],
    FORBID_ATTR: ["style", "srcdoc", "formaction"],
    ALLOWED_URI_REGEXP:
      /^(?:(?:https?|blob):|\/\/(?!\/)|data:image\/(?:png|jpe?g|gif|webp|avif);base64,)/i,
  });
  const document = new DOMParser().parseFromString(sanitizedHtml, "text/html");

  // Reading source URLs lets callers proxy remote images and move data URIs to blob storage.
  const imageSources = [...new Set(
    Array.from(document.querySelectorAll("img"))
      .map(pickImageSource)
      .filter((source): source is string => source !== null),
  )];

  const turndown = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
    emDelimiter: "*",
    strongDelimiter: "**",
    linkStyle: "inlined",
  });
  turndown.remove(["script", "style", "noscript", "iframe", "object", "embed"]);
  turndown.addRule("fencedCodeWithLang", {
    filter: (node) => node.nodeName === "PRE" && node.querySelector("code") !== null,
    replacement: (_content, node) => {
      const code = node.querySelector("code");
      if (!code) return "";
      const languageClass = Array.from(code.classList).find((name) => /^(?:language|lang)-[\w+-]+$/.test(name));
      const language = languageClass?.replace(/^(?:language|lang)-/, "") ?? "";
      return `\n\n\`\`\`${language}\n${code.textContent ?? ""}\n\`\`\`\n\n`;
    },
  });
  turndown.addRule("image", {
    filter: "img",
    replacement: (_content, node) => {
      // `data-src` / `data-original` are not URI attributes to DOMPurify, so a lazy-loading
      // attribute carrying `javascript:` used to be written into the note's markdown verbatim
      // (QA P1/Q5). Only http(s), a same-origin path, or an inline image data URI is kept.
      const source = pickImageSource(node);
      if (!source) return "";
      // One line inside the brackets, or the markdown image regex (and its pending: replacement)
      // would not match an alt with a line break in it.
      const alt = (node.getAttribute("alt") ?? "").replace(/\s+/g, " ").replace(/\[/g, "\\[").replace(/\]/g, "\\]");
      return `![${alt}](${source})`;
    },
  });

  const markdown = turndown.turndown(document.body.innerHTML).replace(/\n{3,}/g, "\n\n").trim();
  return { markdown, imageSources };
}
