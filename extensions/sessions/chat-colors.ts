import type { AssistantMessageComponent, ExtensionAPI, Theme, ThemeBg, ThemeColor, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import type { Color, Component, Markdown } from "@earendil-works/pi-tui";

type Colors = Pick<typeof import("@earendil-works/pi-tui"), "backgroundAnsi" | "foregroundAnsi" | "parseColor" | "colorToRgb" | "mixColors" | "indexedColor">;
type Drawing = Colors & Pick<typeof import("@earendil-works/pi-tui"), "Container" | "Markdown" | "stripTerminalSequences" | "visibleWidth">;
type Hosts = { Theme: typeof Theme; UserMessageComponent: typeof UserMessageComponent; AssistantMessageComponent: typeof AssistantMessageComponent };
type Surface = "user" | "assistant";
const GOLD = "#FEC90A";
const EYES = ["#299DF0", "#4DCFFF", "#8CEAFF"];
const OCTANT_REPLY_MARK = "\u{1CD33}".repeat(3); // The middle two quarters of each cell.
const FALLBACK_REPLY_MARK = "▬▬▬";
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
    return { heading: fg(readable(heading,bg,panel)), blue: seeds.map(s => fg(readable(s,bg,panel))) };
  };
  const text = theme.colors.userMessageText;
  const adjusted = readable(text,sent);
  return { user: forSurface("user"), assistant: forSurface("assistant"), sent: ui.backgroundAnsi(sent,mode),
    userInk: adjusted === text ? undefined : fg(adjusted) };
}

/** Pi has no native-chat style hook. Scope its theme calls to native message rendering,
 * without replacing the active theme, Markdown parser, links, or transcript content. */
export function mountChatColors(host: Hosts, ui: Drawing, getTheme?: () => Theme) {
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
  const canMark = Boolean(getTheme && oldMarkdown && ui.Container && ui.visibleWidth && ui.stripTerminalSequences);
  // Ghostty draws octants itself. Other terminals may lack the glyph in their font.
  const ghostty = process.env.TERM_PROGRAM === "ghostty" || process.env.TERM === "xterm-ghostty";
  const replyMark = canMark && ghostty && ui.visibleWidth(OCTANT_REPLY_MARK) === 3 ? OCTANT_REPLY_MARK : FALLBACK_REPLY_MARK;
  const markWidth = canMark ? ui.visibleWidth(replyMark + " ") : 0;
  let textChildren: readonly Component[] | undefined;
  const marks = new WeakMap<Markdown, {
    width: number; nativeWidth: number; source: readonly string[]; ink: readonly string[]; lines: readonly string[];
  }>();
  const firstTextLine = (lines: readonly string[]) => lines.findIndex(line =>
    !line.includes("\x1b_G") && !line.includes("\x1b]1337;File=") && ui.stripTerminalSequences(line).trim() !== "");
  function drawMarkdown(this: Markdown, width: number) {
    if (!textChildren?.includes(this)) return oldMarkdown!.call(this,width);
    const cached = marks.get(this);
    let nativeWidth = cached?.width === width ? cached.nativeWidth : width;
    let source = oldMarkdown!.call(this,nativeWidth);
    const ink = palette(getTheme!()).assistant.blue;
    if (cached?.width === width && cached.source === source && cached.ink === ink) {
      textChildren = undefined;
      return cached.lines;
    }
    if (nativeWidth !== width && cached?.source !== source) {
      nativeWidth = width;
      source = oldMarkdown!.call(this,width);
    }
    let row = firstTextLine(source);
    if (row < 0) return source;
    textChildren = undefined;
    const mark = ramp(replyMark,ink) + " ";
    const decorate = (line: string) => {
      const text = line.replace(/ +$/u,"");
      const remaining = width - ui.visibleWidth(text) - markWidth;
      if (remaining < 0) return;
      const margin = /^ */u.exec(text)![0].length;
      return text.slice(0,margin) + mark + text.slice(margin) + " ".repeat(remaining);
    };
    let line = decorate(source[row]);
    if (line === undefined && nativeWidth === width) {
      // First use the existing line's spare columns. If it is full, let Pi wrap
      // this text block at the reduced width, before computing child positions.
      const reduced = oldMarkdown!.call(this,width-markWidth);
      const reducedRow = firstTextLine(reduced);
      if (reducedRow >= 0) line = decorate(reduced[reducedRow]);
      if (line !== undefined) { source = reduced; nativeWidth = width-markWidth; row = reducedRow; }
    }
    if (line === undefined) return source;
    const lines = [...source]; lines[row] = line;
    marks.set(this,{ width, nativeWidth, source, ink, lines });
    return lines;
  }
  const render = (original: (width: number) => readonly string[], kind: Surface) =>
    function (this: UserMessageComponent | AssistantMessageComponent, width: number) {
      const previous = surface, previousText = textChildren;
      surface = kind;
      const body = canMark && kind === "assistant" && width - markWidth >= 8 && this.children.length === 1 ? this.children[0] : undefined;
      // Native assistant text is a direct Markdown child of the body container.
      // Thinking Markdown is nested in its click region; diagnostics use Text.
      textChildren = body && body instanceof ui.Container ? body.children : undefined;
      try { return original.call(this,width); } finally { surface = previous; textChildren = previousText; }
    };
  const [oldUser,oldAssistant,oldFg,oldBg] = [user.render,assistant.render,theme.fg,theme.bg] as const;
  const drawUser = render(oldUser,"user"), drawAssistant = render(oldAssistant,"assistant");
  function styledFg(this: Theme, token: ThemeColor, text: string) {
    if (!surface) return oldFg.call(this,token,text);
    if (token === "mdHeading") return palette(this)[surface].heading + text + fgReset;
    if (token === "mdCode" || token === "mdLink") return ramp(text,palette(this)[surface].blue);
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
  if (canMark) markdown.render = drawMarkdown;
  return () => {
    if (user.render === drawUser) user.render = oldUser;
    if (assistant.render === drawAssistant) assistant.render = oldAssistant;
    if (theme.fg === styledFg) theme.fg = oldFg;
    if (theme.bg === styledBg) theme.bg = oldBg;
    if (canMark && markdown.render === drawMarkdown) markdown.render = oldMarkdown!;
    surface = undefined; textChildren = undefined;
  };
}

export function registerChatColors(pi: ExtensionAPI, host: Hosts, ui: Drawing) {
  let dispose: (() => void) | undefined;
  pi.on("session_start", (_e,ctx) => {
    if (ctx.mode === "tui" && !dispose && !process.env.NO_COLOR && process.env.TERM !== "dumb") {
      dispose = mountChatColors(host,ui,() => ctx.ui.theme);
    }
  });
  pi.on("session_shutdown", () => { dispose?.(); dispose = undefined; });
}
