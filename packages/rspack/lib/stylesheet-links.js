const escapeAttribute = (value) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const unescapeAttribute = (value) =>
  value
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/**
 * Rewrite the URLs of the stylesheets that Rspack emitted into the app's head.
 *
 * HtmlRspackPlugin writes its <link> tags into the static head at build time,
 * so they never reach the manifest whose CSS and JS URLs the boilerplate passes
 * through the bundled URL hook. Only root-relative URLs inside the chunks
 * directory are rewritten: tags written by the app, and URLs that already carry
 * a custom output.publicPath, are left as they are.
 *
 * @param {string} head - The static head HTML of the app
 * @param {string} chunksContext - The Rspack chunks directory name
 * @param {(url: string) => string} rewriteUrl - The bundled JS/CSS URL hook
 * @returns {string} The head with the stylesheet URLs rewritten
 */
export function rewriteRspackStylesheetLinks(head, chunksContext, rewriteUrl) {
  // Match comments too, so that links inside them are skipped.
  return head.replace(/<!--[\s\S]*?-->|<link\b[^>]*>/gi, (tag) => {
    if (tag.startsWith("<!--") || !/\srel=(["'])stylesheet\1/i.test(tag)) {
      return tag;
    }
    return tag.replace(/(\shref=)(["'])(.*?)\2/i, (attribute, name, quote, href) => {
      const url = unescapeAttribute(href);
      return url.startsWith(`/${chunksContext}/`)
        ? `${name}"${escapeAttribute(rewriteUrl(url))}"`
        : attribute;
    });
  });
}
