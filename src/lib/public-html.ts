import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
import { scanPublicPii } from "./public-blog.js";

// Parse the sanitised fragment as the browser does (including character references).
// Join adjacent text nodes across markup, but scan attribute values separately.
export function scanPublicHtml(html: string) {
  const text: string[] = [];
  const attrs: string[] = [];
  const stack: DefaultTreeAdapterMap["childNode"][] = parseFragment(html).childNodes.reverse();
  while (stack.length) {
    const node = stack.pop()!;
    if ("value" in node) text.push(node.value);
    if ("attrs" in node) {
      for (const attr of node.attrs) attrs.push(attr.value);
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
    }
  }
  return scanPublicPii([text.join(""), ...attrs].join("\n"));
}
