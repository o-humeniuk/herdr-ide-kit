// Copy of the file type table in mods/claude-files/main.js: a mod cannot import from another mod. Keep the two the same.
// File types, told apart as in an IDE: a tinted glyph from icons/ or a short colored label.
const glyph = (icon, color) => ({ icon: `icons/${icon}.svg`, color }), label = (text, color) => ({ text, color });
const TYPES = {
  java: glyph("java", "#e8894a"), kt: glyph("kotlin", "#a97bff"), kts: glyph("kotlin", "#a97bff"), py: glyph("python", "#5a9fd4"),
  go: glyph("go", "#00add8"), rb: glyph("ruby", "#e0575b"), php: glyph("php", "#8892bf"), lua: glyph("lua", "#6c8cd5"), scala: glyph("scala", "#e0575b"),
  sh: glyph("shell", "#89d051"), bash: glyph("shell", "#89d051"), ps1: glyph("shell", "#5a9fd4"), bat: glyph("shell", "#c9a227"), cmd: glyph("shell", "#c9a227"),
  tf: glyph("terraform", "#8f63d9"), tfvars: glyph("terraform", "#8f63d9"), hcl: glyph("terraform", "#8f63d9"),
  js: label("JS", "#e8d44d"), mjs: label("JS", "#e8d44d"), cjs: label("JS", "#e8d44d"), jsx: label("JS", "#e8d44d"),
  ts: label("TS", "#4a9eea"), tsx: label("TS", "#4a9eea"),
  json: label("{}", "#d9b74a"), jsonc: label("{}", "#d9b74a"),
  xml: label("<>", "#e8894a"), xsd: label("<>", "#e8894a"), xsl: label("<>", "#e8894a"), wsdl: label("<>", "#e8894a"), bpmn: label("<>", "#5fb85f"),
  html: label("<>", "#e5673d"), htm: label("<>", "#e5673d"), jsp: label("<>", "#e5673d"), ftl: label("<>", "#e5673d"), ftlh: label("<>", "#e5673d"), jspf: label("<>", "#e5673d"), xhtml: label("<>", "#e5673d"), vue: label("<>", "#42b883"),
  css: label("#", "#4a9eea"), scss: label("#", "#d6719f"), less: label("#", "#4a9eea"),
  md: label("M\u2193", "#56a8f5"), markdown: label("M\u2193", "#56a8f5"), txt: label("T", "#9aa0a8"), log: label("\u2261", "#9aa0a8"),
  yaml: label("Y", "#d96b6b"), yml: label("Y", "#d96b6b"), toml: label("T", "#d96b6b"), properties: label("P", "#9aa0a8"), ini: label("P", "#9aa0a8"), conf: label("P", "#9aa0a8"), env: label("P", "#c9a227"),
  sql: label("SQ", "#f0a030"), drl: label("DR", "#d96b6b"), rptdesign: label("RP", "#4a9eea"), rptlibrary: label("RP", "#4a9eea"), csv: label("CS", "#5fb85f"), xlsx: label("XL", "#5fb85f"), xls: label("XL", "#5fb85f"),
  pdf: label("PD", "#e5484d"), doc: label("W", "#4a9eea"), docx: label("W", "#4a9eea"),
  png: label("\u25a3", "#b48ead"), jpg: label("\u25a3", "#b48ead"), jpeg: label("\u25a3", "#b48ead"), gif: label("\u25a3", "#b48ead"), svg: label("\u25a3", "#d9b74a"), ico: label("\u25a3", "#b48ead"),
  zip: label("Z", "#b5a642"), jar: label("Z", "#e8894a"), war: label("Z", "#e8894a"), gz: label("Z", "#b5a642"), tar: label("Z", "#b5a642"),
  class: label("C", "#6b7280"), lock: label("L", "#6b7280"), pem: label("K", "#c9a227"), key: label("K", "#c9a227"), fmw: label("FM", "#e8894a"),
};
const NAMES = [
  [/^dockerfile/i, glyph("docker", "#2f9bea")], [/^docker-compose.*\.ya?ml$/i, glyph("docker", "#2f9bea")], [/^pom\.xml$/i, glyph("mvn", "#e0575b")],
  [/^\.git(ignore|attributes|modules)$/i, glyph("git", "#f05032")], [/^\.gitlab-ci\.yml$/i, glyph("glab", "#fc6d26")],
  [/^package(-lock)?\.json$/i, glyph("npm", "#e0575b")], [/^(claude|agents)(\.local)?\.md$/i, glyph("claude", "#d97757")], [/^makefile$/i, glyph("make", "#9aa0a8")],
];
export const fileType = name => NAMES.find(([re]) => re.test(name))?.[1] ?? TYPES[name.includes(".") ? name.split(".").pop().toLowerCase() : ""] ?? null;
