// Move the images of a pasted/dropped clip into note attachments, three at a time.
//
// A page clipboard usually carries remote image URLs. Some of those hosts do not send CORS
// headers, so a direct fetch can fail even though the browser can display the picture; the
// same-origin Worker proxy is the fallback that makes the copy independent of the host later.
import { dataUrlToBlob, proxyImageUrl, supportsImageSrc } from "./clip-core";

export interface UploadedFile {
  url: string;
  content_type: string;
}

export interface ClipUploadJob {
  jobId: string;
  src: string;
  alt: string;
}

export interface ClipUploadResult {
  /** jobId -> the Markdown that replaces its `pending://` placeholder */
  replacements: Map<string, string>;
  failed: number;
}

async function readSource(src: string): Promise<Blob> {
  if (!supportsImageSrc(src)) throw new Error("unsupported_image_source");
  // `fetch("data:…")` is refused by the app's CSP (connect-src has no data:), so decode locally.
  if (src.startsWith("data:")) return dataUrlToBlob(src);
  if (src.startsWith("blob:")) {
    const local = await fetch(src);
    if (!local.ok) throw new Error(`local_image_${local.status}`);
    return local.blob();
  }
  try {
    const direct = await fetch(src, { mode: "cors", credentials: "omit" });
    const type = direct.headers.get("content-type") ?? "";
    // An SVG is a document, not a picture: it must never be re-served from our origin.
    if (direct.ok && type.startsWith("image/") && !type.includes("svg")) return direct.blob();
  } catch {
    // CORS refusal or network error: fall through to the Worker proxy.
  }
  const proxied = await fetch(proxyImageUrl(src));
  if (!proxied.ok) throw new Error(`image_proxy_${proxied.status}`);
  return proxied.blob();
}

export async function runClipUploads(
  jobs: ClipUploadJob[],
  opts: {
    upload: (blob: Blob, filename: string) => Promise<UploadedFile>;
    onProgress?: (done: number, total: number) => void;
    concurrency?: number;
  },
): Promise<ClipUploadResult> {
  const replacements = new Map<string, string>();
  const total = jobs.length;
  let cursor = 0;
  let done = 0;
  let failed = 0;

  async function worker(): Promise<void> {
    while (cursor < total) {
      const job = jobs[cursor];
      cursor += 1;
      if (!job) return;
      try {
        const blob = await readSource(job.src);
        const extension = (blob.type.split("/")[1] ?? "png").replace("jpeg", "jpg");
        const uploaded = await opts.upload(blob, `${job.jobId}.${extension === "svg+xml" ? "png" : extension}`);
        const label = job.alt || "image";
        replacements.set(
          job.jobId,
          /^image\//.test(uploaded.content_type) ? `![${label}](${uploaded.url})` : `[${label}](${uploaded.url})`,
        );
      } catch {
        failed += 1;
      } finally {
        done += 1;
        opts.onProgress?.(done, total);
      }
    }
  }

  const width = Math.max(1, Math.min(opts.concurrency ?? 3, total));
  await Promise.all(Array.from({ length: width }, () => worker()));
  return { replacements, failed };
}
