// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
function block(css:string,selector:string){const start=css.indexOf(`${selector} {`);expect(start,selector).toBeGreaterThanOrEqual(0);return Object.fromEntries([...css.slice(start,css.indexOf("}",start)).matchAll(/(?:^|\n)\s*([\w-]+):\s*([^;]+);/g)].map(match=>[match[1]!,match[2]!.trim()]));}
function ratio(a:string,b:string){const lum=(s:string)=>{const values=s.slice(1).match(/../g)!.map(v=>parseInt(v,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return values[0]!*.2126+values[1]!*.7152+values[2]!*.0722};const x=lum(a),y=lum(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)}
it("keeps table headers opaque before a palette is initialized",()=>{
 const css=readFileSync(new URL("./tokens.css",import.meta.url),"utf8");
 for(const selector of [":root",".dark"]){const tokens=block(css,selector);expect(tokens["--table-header"]).toMatch(/^#[a-f0-9]{6}$/i);}
});
it("matches the approved graphite and low-glare surfaces in both modes",()=>{
 const css=readFileSync(new URL("./palettes.css",import.meta.url),"utf8");
 const expected=[{selector:":root[data-palette]",shell:"#e5e8e6",canvas:"#edf0ed",surface:"#f3f5f0",raised:"#f5f6f2",foreground:"#283734"},{selector:":root.dark[data-palette]",shell:"#121820",canvas:"#19212b",surface:"#202b37",raised:"#2a3644",foreground:"#dce3ec"}];
 for(const item of expected){const tokens=block(css,item.selector);expect(tokens["--app-shell"]).toBe(item.shell);expect(tokens["--page-canvas"]).toBe(item.canvas);expect(tokens["--surface"]).toBe(item.surface);expect(tokens["--surface-raised"]).toBe(item.raised);expect(tokens["--foreground"]).toBe(item.foreground);expect(new Set([item.shell,item.canvas,item.surface,item.raised]).size).toBe(4);}
});
it("uses the same first-paint surfaces before a palette is initialized",()=>{
 const css=readFileSync(new URL("./tokens.css",import.meta.url),"utf8"),palettes=readFileSync(new URL("./palettes.css",import.meta.url),"utf8");
 for(const [fallback,palette] of [[":root",":root[data-palette]"],[".dark",":root.dark[data-palette]"]])for(const name of ["--app-shell","--page-canvas","--surface","--surface-raised","--foreground","--muted-foreground"]){expect(block(css,fallback!)[name]).toBe(block(palettes,palette!)[name]);}
});
it("uses native clear product typography without shrinking body or micro text",()=>{
 const css=readFileSync(new URL("./palettes.css",import.meta.url),"utf8"),tokens=readFileSync(new URL("./tokens.css",import.meta.url),"utf8");
 expect(block(css,":root[data-palette]")["--font-sans"]).toMatch(/^-apple-system, BlinkMacSystemFont,/);
 expect(block(css,":root[data-palette]")["-webkit-font-smoothing"]).toBe("auto");
 expect(block(css,":root[data-palette] body")["font-size"]).toBe("var(--text-body)");
 expect(tokens).toMatch(/--text-micro:\s*12px;/);expect(tokens).toMatch(/--text-body:\s*15px;/);expect(tokens).toMatch(/--text-label:\s*14px;/);
});
it("preserves native Japanese glyph ordering under the product palette",()=>{
 const css=readFileSync(new URL("./palettes.css",import.meta.url),"utf8");
 expect(block(css,":root[data-palette]:lang(ja)")["--font-sans"]).toMatch(/^"Hiragino Sans",/);
});
it("removes expanded density indent and label margins in icon-only navigation",()=>{
 const css=readFileSync(new URL("./palettes.css",import.meta.url),"utf8");
 const scope='[data-slot="sidebar"][data-collapsible="icon"] [data-nav-density="compact"]';
 expect(block(css,`${scope} [data-slot="sidebar-group-content"]`)["padding-inline-start"]).toBe("0");
 expect(block(css,`${scope} [data-slot="sidebar-group-label"]`)["margin-top"]).toBe("-24px");
 expect(block(css,`${scope} [data-slot="sidebar-menu-button"]`)["min-height"]).toBe("0");
});
it.each(["aurora","nebula","jade"])("keeps %s readable in both modes and preserves state color roles",(palette)=>{
 const css=readFileSync(new URL("./palettes.css",import.meta.url),"utf8");
 for(const dark of [false,true]){
  const tokens={...block(css,":root[data-palette]"),...(dark?block(css,":root.dark[data-palette]"):{}),...block(css,`:root${dark?".dark":""}[data-palette="${palette}"]`)};
  const get=(name:string):string=>{const value=tokens[name]!;return value.startsWith("var(")?get(value.slice(4,-1)):value};
  for(const surface of ["--page-canvas","--surface","--surface-hover","--surface-selected","--surface-raised"]){expect(ratio(get("--foreground"),get(surface))).toBeGreaterThanOrEqual(4.5);expect(ratio(get("--muted-foreground"),get(surface))).toBeGreaterThanOrEqual(4.5);expect(ratio(get("--faint-foreground"),get(surface))).toBeGreaterThanOrEqual(3);}
  expect(ratio(get("--primary"),get("--primary-foreground"))).toBeGreaterThanOrEqual(4.5);
  expect(ratio(get("--sidebar-primary"),get("--sidebar-primary-foreground"))).toBeGreaterThanOrEqual(4.5);
  expect(ratio(get("--sidebar"),get("--sidebar-muted"))).toBeGreaterThanOrEqual(4.5);
  expect(get("--brand")).not.toBe(get("--success"));
 }
});
