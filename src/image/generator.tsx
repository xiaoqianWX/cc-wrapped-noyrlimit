import satori from "satori";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import logo from "../../assets/images/claude-code-logo.svg" with { type: "text" };
import { WrappedTemplate } from "./template";
import { TokenRateTemplate, type TokenRateBrand } from "./rate-template";
import type { ClaudeCodeStats } from "../types";
import type { TokenRateChart } from "../rates";
import { loadFonts } from "./fonts";
import { layout } from "./design-tokens";

const CLAUDE_LOGO_DATA_URL = `data:image/svg+xml;base64,${Buffer.from(logo).toString("base64")}`;

const RATE_BRAND: TokenRateBrand = {
  productName: "Claude Code",
  logoDataUrl: CLAUDE_LOGO_DATA_URL,
  seriesColors: ["#D97757", "#3B74B8", "#2E8B6E"],
  circleTopRightOpacity: 0.12,
  circleBottomLeftOpacity: 0.12,
};

let resvgInitPromise: Promise<void> | null = null;

function ensureResvgInit(): Promise<void> {
  if (!resvgInitPromise) {
    resvgInitPromise = Bun.file(resvgWasm)
      .arrayBuffer()
      .then((buf) => initWasm(buf));
  }
  return resvgInitPromise;
}

export interface GeneratedImage {
  /** Full resolution PNG buffer for saving/clipboard */
  fullSize: Buffer;
  /** Scaled PNG buffer for terminal display (75% of full size) */
  displaySize: Buffer;
}

async function rasterizeSvg(svg: string): Promise<GeneratedImage> {
  await ensureResvgInit();
  const [fullSize, displaySize] = [1, 0.75].map((v) => {
    const resvg = new Resvg(svg, {
      fitTo: {
        mode: "zoom",
        value: v,
      },
    });
    return Buffer.from(resvg.render().asPng());
  });
  return { fullSize, displaySize };
}

export async function generateImage(stats: ClaudeCodeStats): Promise<GeneratedImage> {
  const svg = await satori(<WrappedTemplate stats={stats} />, {
    width: layout.canvas.width,
    height: layout.canvas.height,
    fonts: await loadFonts(),
  });
  return rasterizeSvg(svg);
}

export async function generateTokenRateImage(chart: TokenRateChart): Promise<GeneratedImage> {
  const svg = await satori(<TokenRateTemplate chart={chart} brand={RATE_BRAND} />, {
    width: layout.canvas.width,
    height: layout.canvas.height,
    fonts: await loadFonts(),
  });
  return rasterizeSvg(svg);
}
