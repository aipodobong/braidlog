// Minimal typings for the `turndown` package (MIT), which ships ESM code without types.
// Only the surface the rich-clip converter uses is declared: a new rule is the one place we
// reach past the defaults.
declare module "turndown" {
  interface Options {
    headingStyle?: string;
    codeBlockStyle?: string;
    bulletListMarker?: string;
    emDelimiter?: string;
    strongDelimiter?: string;
    linkStyle?: string;
    hr?: string;
  }

  interface Rule {
    filter: string | ((node: HTMLElement) => boolean);
    replacement: (content: string, node: HTMLElement) => string;
  }

  class TurndownService {
    constructor(options?: Options);
    addRule(key: string, rule: Rule): void;
    remove(tags: string | string[]): void;
    turndown(html: string): string;
  }

  export default TurndownService;
}
