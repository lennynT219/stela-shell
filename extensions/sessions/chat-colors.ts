import type { AssistantMessageComponent, ExtensionAPI, Theme, ThemeBg, ThemeColor, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import type { Color, Container, Markdown } from "@earendil-works/pi-tui";
import { replyGradient, replyLayout } from "./reply-edge.ts";

type Colors = Pick<typeof import("@earendil-works/pi-tui"), "backgroundAnsi" | "foregroundAnsi" | "parseColor" | "colorToRgb" | "mixColors" | "indexedColor">;
type Drawing = Colors & Pick<typeof import("@earendil-works/pi-tui"), "Container" | "Markdown" | "stripTerminalSequences">;
type Hosts = { Theme: typeof Theme; UserMessageComponent: typeof UserMessageComponent; AssistantMessageComponent: typeof AssistantMessageComponent };
type Surface = "user" | "assistant";
type BlockInk = (role: ThemeColor, text: string) => string | undefined;
type RenderBlock = (this: Markdown, block: unknown, token: { type: string; depth?: number }, ...args: unknown[]) => unknown;
const GOLD = "#FEC90A";
const EYES = ["#299DF0", "#4DCFFF", "#8CEAFF"];
const MIN_CONTRAST = 4.5;
const segmenter = new Intl.Segmenter();
const fgReset = "\x1b[39m";

function ramp(text: string, colors: readonly string[]) {
  if (!text) return text;
  if (text.length > 4096) return colors[1] + text + fgReset;
  const pieces = text.split(/(\x1b\[[0-9;:]*m)/u);
  // Do not insert styling into a non-SGR control (e.g. a nested OSC hyperlink).
  if (pieces.some((s, i) => i % 2 === 0 && /[\x1b\x80-\x9f]/u.test(s))) return colors[1] + text + fgReset;
  const runs = pieces.map((s, i) => i % 2 ? s : Array.from(segmenter.segment(s), item => item.segment));
  const count = runs.reduce((n, s) => n + (typeof s === "string" ? 0 : s.length), 0);
  let position = 0, previous = "", result = "";
  for (const run of runs) {
    if (typeof run === "string") { result += run; previous = ""; continue; }
    for (const grapheme of run) {
      const color = colors[count <= 1 ? 1 : Math.round(position * 2 / (count - 1))];
      result += (color === previous ? "" : color) + grapheme;
      previous = color; position++;
    }
  }
  return result + fgReset;
}

function chatPalette(theme: Theme, ui: Colors) {
  const light = theme.appearance === "light", mode = theme.getColorMode(), indexed = mode === "256color";
  const color = ui.parseColor, index = ui.indexedColor;
  const base = color(light ? "#FFFFFF" : "#1B1C22");
  // Use Pi's already resolved terminal default, if one of these roles exposes it.
  const defaultRole = (["toolPendingBg", "userMessageBg", "toolSuccessBg"] as const).find(role => theme.getBgAnsi(role) === "\x1b[49m");
  // On a generated/custom theme without a default slot, the pending panel is a
  // conservative backdrop reference: Pi moves this panel toward the text color.
  const background = defaultRole !== undefined ? theme.colors[defaultRole]
    : theme.name === "dark" || theme.name === "light" ? base : theme.colors.toolPendingBg;
  const sent = indexed ? index(light ? 195 : 24) : ui.mixColors(base,color(EYES[1]),light?.16:.13,"srgb");
  const display = (c: Color) => {
    const i = /;5;(\d+)m$/.exec(ui.foregroundAnsi(c,mode));
    return ui.colorToRgb(i ? index(Number(i[1])) : c);
  };
  const luminance = (c: Color, quantize = true) => {
    const {r,g,b} = quantize ? display(c) : ui.colorToRgb(c);
    const f = (n: number) => (n /= 255) <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4;
    return .2126*f(r) + .7152*f(g) + .0722*f(b);
  };
  const readable = (seed: Color, bg: Color, quantizeBg = true) => {
    const b = luminance(bg,quantizeBg), fg = luminance(seed);
    if ((Math.max(b,fg)+.05)/(Math.min(b,fg)+.05) >= MIN_CONTRAST) return seed;
    // Settle custom or near-gray terminal surfaces without changing the theme itself.
    const end = (1.05/(b+.05) >= (b+.05)/.05) ? color("#FFFFFF") : color("#000000");
    for (let step = 1; step < 16; step++) {
      const candidate = ui.mixColors(seed,end,step/16,"srgb"), n = luminance(candidate);
      if ((Math.max(b,n)+.05)/(Math.min(b,n)+.05) >= MIN_CONTRAST) return candidate;
    }
    return end;
  };
  const fg = (c: Color) => ui.foregroundAnsi(c,mode);
  const forSurface = (surface: Surface) => {
    const bg = surface === "user" ? sent : background;
    const seeds = indexed ? (light ? [19,25,24] : surface === "user" ? [87,159,195] : [39,45,123]).map(index)
      : (light ? ["#00558E", "#006087", "#17688B"] : EYES).map(color);
    const heading = indexed ? index(light ? 58 : 220) : color(light ? "#755600" : GOLD);
    const panel = surface === "user";
    const stops = seeds.map(s => readable(s,bg,panel));
    return { heading: fg(readable(heading,bg,panel)), blue: stops.map(fg), stops };
  };
  const text = theme.colors.userMessageText;
  const adjusted = readable(text,sent), assistant = forSurface("assistant");
  return { user: forSurface("user"), assistant, edge: replyGradient(ui,mode,assistant.stops), sent: ui.backgroundAnsi(sent,mode),
    userInk: adjusted === text ? undefined : fg(adjusted) };
}

// Panels resolve the very same stops (including indexed and custom-theme contrast adjustments).
export function panelReplyEdge(theme: Theme, ui: Colors) { return chatPalette(theme,ui).edge; }

/** Pi has no native-chat style hook. Scope its theme calls to native message rendering,
 * without replacing the active theme, Markdown parser, links, or transcript content. */
export function mountChatColors(host: Hosts, ui: Drawing, getTheme?: () => Theme, blockInk?: BlockInk) {
  const { Theme, UserMessageComponent, AssistantMessageComponent } = host;
  if (!Theme || !UserMessageComponent || !AssistantMessageComponent) return;
  const user = UserMessageComponent.prototype, assistant = AssistantMessageComponent.prototype, theme = Theme.prototype;
  if (![[user,"render"],[assistant,"render"],[theme,"fg"],[theme,"bg"]].every(([target,key]) => {
    const d = Object.getOwnPropertyDescriptor(target,key as string);
    return d?.writable && typeof d.value === "function";
  })) return;

  let surface: Surface | undefined;
  const cache = new WeakMap<Theme["colors"], ReturnType<typeof chatPalette>>();
  function palette(t: Theme) {
    const colors = t.colors;
    let p = cache.get(colors);
    if (!p) { p = chatPalette(t,ui); cache.set(colors,p); }
    return p;
  }
  const markdown = ui.Markdown?.prototype;
  const markdownRender = markdown && Object.getOwnPropertyDescriptor(markdown,"render");
  const oldMarkdown = markdownRender?.writable && typeof markdownRender.value === "function" ? markdown.render : undefined;
  const layout = getTheme && oldMarkdown && ui.Container && ui.stripTerminalSequences ? replyLayout(ui,oldMarkdown) : undefined;
  // The Markdown theme callback doesn't receive the heading level. Read it from Pi's parsed
  // top-level block, leaving its inline formatting, wrapping, and Markdown source to Pi.
  const blockRender = markdown && Object.getOwnPropertyDescriptor(markdown,"renderBlock");
  const oldBlock = blockRender?.writable && typeof blockRender.value === "function" ? blockRender.value as RenderBlock : undefined;
  let reply: ReadonlyMap<Markdown, readonly string[]> | undefined;
  let replyBody: Container | undefined, subtitle = false;
  function drawMarkdown(this: Markdown, width: number) {
    return reply?.get(this) ?? oldMarkdown!.call(this,width);
  }
  function drawBlock(this: Markdown, block: unknown, token: Parameters<RenderBlock>[1], ...args: unknown[]) {
    const depth = token?.depth;
    if (token?.type !== "heading" || typeof depth !== "number" || depth < 2 || depth > 6 || !replyBody?.children.includes(this)) {
      return oldBlock!.call(this,block,token,...args);
    }
    const previous = subtitle;
    subtitle = true;
    try { return oldBlock!.call(this,block,token,...args); }
    finally { subtitle = previous; }
  }
  const render = (original: (width: number) => readonly string[], kind: Surface) =>
    function (this: UserMessageComponent | AssistantMessageComponent, width: number) {
      const previous = surface, previousReply = reply, previousBody = replyBody, previousSubtitle = subtitle;
      surface = kind; reply = undefined; replyBody = undefined; subtitle = false;
      try {
        const body = kind === "assistant" && this.children.length === 1 ? this.children[0] : undefined;
        if (body && ui.Container && body instanceof ui.Container) {
          replyBody = body;
          // Pi 1.7 passes its outputPad to reply Markdown. An unknown layout gets native, unboxed text.
          const pad = layout && width >= 12 ? Reflect.get(this,"outputPad") : undefined;
          if (layout && Number.isSafeInteger(pad) && pad >= 0 && width - Math.max(2,pad) - pad >= 8) {
            reply = layout(body.children,width,pad,palette(getTheme!()).edge);
          }
        }
        return original.call(this,width);
      } finally { surface = previous; reply = previousReply; replyBody = previousBody; subtitle = previousSubtitle; }
    };
  const [oldUser,oldAssistant,oldFg,oldBg] = [user.render,assistant.render,theme.fg,theme.bg] as const;
  const drawUser = render(oldUser,"user"), drawAssistant = render(oldAssistant,"assistant");
  function styledFg(this: Theme, token: ThemeColor, text: string) {
    if (!surface) return oldFg.call(this,token,text);
    if (surface === "assistant") {
      const ink = blockInk?.(token,text);
      if (ink !== undefined) return ink;
    }
    if (token === "mdCode" || token === "mdLink" || (token === "mdHeading" && subtitle)) return ramp(text,palette(this)[surface].blue);
    if (token === "mdHeading") return palette(this)[surface].heading + text + fgReset;
    if (surface === "user" && token === "userMessageText") {
      const ink = palette(this).userInk;
      if (ink) return ink + text + fgReset;
    }
    return oldFg.call(this,token,text);
  }
  function styledBg(this: Theme, token: ThemeBg, text: string) {
    return surface === "user" && token === "userMessageBg" ? palette(this).sent + text + "\x1b[49m" : oldBg.call(this,token,text);
  }
  user.render = drawUser; assistant.render = drawAssistant; theme.fg = styledFg; theme.bg = styledBg;
  if (layout) markdown.render = drawMarkdown;
  if (oldBlock) Object.defineProperty(markdown,"renderBlock",{ ...blockRender, value: drawBlock });
  return () => {
    if (user.render === drawUser) user.render = oldUser;
    if (assistant.render === drawAssistant) assistant.render = oldAssistant;
    if (theme.fg === styledFg) theme.fg = oldFg;
    if (theme.bg === styledBg) theme.bg = oldBg;
    if (layout && markdown.render === drawMarkdown) markdown.render = oldMarkdown!;
    if (oldBlock && Object.getOwnPropertyDescriptor(markdown,"renderBlock")?.value === drawBlock) {
      Object.defineProperty(markdown,"renderBlock",blockRender!);
    }
    surface = undefined; reply = undefined; replyBody = undefined; subtitle = false;
  };
}

export function registerChatColors(pi: ExtensionAPI, host: Hosts, ui: Drawing, blockInk?: BlockInk) {
  let dispose: (() => void) | undefined;
  pi.on("session_start", (_e,ctx) => {
    if (ctx.mode === "tui" && !dispose && !process.env.NO_COLOR && process.env.TERM !== "dumb") {
      dispose = mountChatColors(host,ui,() => ctx.ui.theme,blockInk);
    }
  });
  pi.on("session_shutdown", () => { dispose?.(); dispose = undefined; });
}
