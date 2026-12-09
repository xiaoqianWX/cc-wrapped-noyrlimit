#!/usr/bin/env bun

import * as p from "@clack/prompts";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { checkClaudeDataExists } from "./collector";
import { calculateStats } from "./stats";
import { generateImage } from "./image/generator";
import { displayInTerminal, getTerminalName } from "./terminal/display";
import { copyImageToClipboard } from "./clipboard";
import { isWrappedAvailable } from "./utils/dates";
import { formatCostFull, formatNumber, formatNumberFull } from "./utils/format";
import type { ClaudeCodeStats } from "./types";
import { loadFonts } from "./image/fonts";
import { buildDashboardPayload, DASHBOARD_PACKAGE } from "./web/adapter";
import { openExternal, writeDashboard } from "./web/open";
import { renderDashboardHtml } from "./web/render";

const VERSION = "1.1.1";

function printHelp() {
  console.log(`
cc-wrapped v${VERSION}

Generate your Claude Code year in review stats card.

USAGE:
  cc-wrapped [OPTIONS]

OPTIONS:
  --year <YYYY>    Generate wrapped for a specific year (default: current year)
  --web, -w        Skip the card and open the interactive dashboard in your browser
  --help, -h       Show this help message
  --version, -v    Show version number

EXAMPLES:
  cc-wrapped              # Generate current year wrapped
  cc-wrapped --year 2025  # Generate 2025 wrapped
  cc-wrapped --web        # Explore your usage in the browser
`);
}

async function main() {
  // Parse command line arguments
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      year: { type: "string", short: "y" },
      web: { type: "boolean", short: "w" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    printHelp();
    process.exit(0);
  }

  if (values.version) {
    console.log(`cc-wrapped v${VERSION}`);
    process.exit(0);
  }

  p.intro("claude code wrapped");

  const requestedYear = values.year ? parseInt(values.year, 10) : new Date().getFullYear();

  const availability = isWrappedAvailable(requestedYear);
  if (!availability.available) {
    if (Array.isArray(availability.message)) {
      availability.message.forEach((line) => p.log.warn(line));
    } else {
      p.log.warn(availability.message || "Wrapped not available yet.");
    }
    p.cancel();
    process.exit(0);
  }

  const dataExists = await checkClaudeDataExists();
  if (!dataExists) {
    p.cancel("Claude Code data not found in ~/.claude\n\nMake sure you have used Claude Code at least once.");
    process.exit(0);
  }

  if (values.web) {
    if (!(await openDashboard(requestedYear))) {
      p.cancel();
      process.exit(1);
    }
    p.outro("Enjoy exploring!");
    process.exit(0);
  }

  const spinner = p.spinner();
  spinner.start("Scanning your Claude Code history...");

  let stats;
  try {
    stats = await calculateStats(requestedYear);
  } catch (error) {
    spinner.stop("Failed to collect stats");
    p.cancel(`Error: ${error}`);
    process.exit(1);
  }

  if (stats.totalSessions === 0) {
    spinner.stop("No data found");
    p.cancel(`No Claude Code activity found for ${requestedYear}`);
    process.exit(0);
  }

  spinner.stop("Found your stats!");

  if (!stats.hasUsageCost) {
    p.log.warn(
      "Estimated cost couldn't be calculated from your Claude logs, so the wrapped will omit Usage Cost."
    );
  }
  const activityDates = Array.from(stats.dailyActivity.keys())
    .map((d) => new Date(d))
    .filter((d) => !Number.isNaN(d.getTime()))
    .sort((a, b) => a.getTime() - b.getTime());
  if (activityDates.length > 1 && requestedYear === new Date().getFullYear()) {
    const spanDays = Math.ceil(
      (activityDates[activityDates.length - 1].getTime() - activityDates[0].getTime()) /
        (1000 * 60 * 60 * 24)
    );
    if (spanDays <= 35) {
      p.log.warn(
        "Claude Code logs are kept ~30 days by default. To keep more history, increase cleanupPeriodDays in your settings.json."
      );
    }
  }

  // Display summary
  const row = (label: string, value: string) => `${`${label}:`.padEnd(15)}${value}`;
  const summaryLines = [
    row("Sessions", formatNumber(stats.totalSessions)),
    row("Messages", formatNumber(stats.totalMessages)),
    row("Total Tokens", formatNumber(stats.totalTokens)),
    stats.totalCacheReadTokens > 0 && row("Cache Read", formatNumber(stats.totalCacheReadTokens)),
    stats.totalCacheWriteTokens > 0 && row("Cache Write", formatNumber(stats.totalCacheWriteTokens)),
    stats.totalOutputTokens > 0 && row("Output", formatNumber(stats.totalOutputTokens)),
    stats.totalReasoningTokens > 0 && row("Reasoning", formatNumber(stats.totalReasoningTokens)),
    row("Projects", formatNumber(stats.totalProjects)),
    row("Streak", `${stats.maxStreak} days`),
    stats.hasUsageCost && row("Usage Cost", `${stats.totalCost.toFixed(2)}$`),
    stats.mostActiveDay && row("Most Active", stats.mostActiveDay.formattedDate),
  ].filter(Boolean);

  p.note(summaryLines.join("\n"), `Your ${requestedYear} in Claude Code`);

  // Generate image
  spinner.start("Generating your wrapped image...");

  let image: { fullSize: Buffer; displaySize: Buffer };
  try {
    image = await generateImage(stats);
  } catch (error) {
    spinner.stop("Failed to generate image");
    p.cancel(`Error generating image: ${error}`);
    process.exit(1);
  }

  spinner.stop("Image generated!");

  const displayed = await displayInTerminal(image.displaySize);
  if (!displayed) {
    p.log.info(`Terminal (${getTerminalName()}) doesn't support inline images`);
  }

  const filename = `cc-wrapped-${requestedYear}.png`;
  const { success, error } = await copyImageToClipboard(image.fullSize, filename);

  if (success) {
    p.log.success("Automatically copied image to clipboard!");
  } else {
    p.log.warn(`Clipboard unavailable: ${error}`);
    p.log.info("You can save the image to disk instead.");
  }

  const defaultPath = join(process.env.HOME || "~", filename);

  const shouldSave = await p.confirm({
    message: `Save image to ~/${filename}?`,
    initialValue: true,
  });

  if (p.isCancel(shouldSave)) {
    p.outro("Cancelled");
    process.exit(0);
  }

  if (shouldSave) {
    try {
      await Bun.write(defaultPath, image.fullSize);
      p.log.success(`Saved to ${defaultPath}`);
    } catch (error) {
      p.log.error(`Failed to save: ${error}`);
    }
  }

  const shouldOpenDashboard = await p.confirm({
    message: "Explore sessions, projects and models in your browser?",
    initialValue: true,
  });

  if (p.isCancel(shouldOpenDashboard)) {
    p.outro("Cancelled");
    process.exit(0);
  }

  if (shouldOpenDashboard) {
    await openDashboard(requestedYear);
  }

  const shouldShare = await p.confirm({
    message: "Share on X (Twitter)? Don't forget to attach your image!",
    initialValue: true,
  });

  if (!p.isCancel(shouldShare) && shouldShare) {
    const tweetUrl = generateTweetUrl(stats);
    const opened = await openExternal(tweetUrl);
    if (opened) {
      p.log.success("Opened X in your browser.");
    } else {
      p.log.warn("Couldn't open browser. Copy this URL:");
      p.log.info(tweetUrl);
    }
    p.log.info("Press CMD / CTRL + V to paste the image.");
  }

  p.outro("Share your wrapped!");
  process.exit(0);
}

function generateTweetUrl(stats: ClaudeCodeStats): string {
  const lines: string[] = [];
  lines.push(`Claude Code Wrapped ${stats.year}`);
  lines.push("");
  lines.push(`Total Tokens: ${formatNumberFull(stats.totalTokens)}`);
  lines.push(`Total Messages: ${formatNumberFull(stats.totalMessages)}`);
  lines.push(`Total Sessions: ${formatNumberFull(stats.totalSessions)}`);
  lines.push("");
  lines.push(`Longest Streak: ${stats.maxStreak} days`);
  lines.push(`Top model: ${stats.topModels[0]?.name ?? "N/A"}`);
  lines.push(
    `Total Estimated Cost: ${stats.hasUsageCost ? formatCostFull(stats.totalCost) : "N/A"}`
  );
  lines.push("");
  lines.push("Get yours: npx cc-wrapped");
  lines.push("");
  lines.push("Credit: @nummanali @moddi3io");
  lines.push("");
  lines.push("(Paste Image Stats with CMD / CTRL + V)");

  const text = lines.join("\n");

  const url = new URL("https://x.com/intent/tweet");
  url.searchParams.set("text", text);
  return url.toString();
}

/** Build the dashboard, save it to the temp folder and open it. Returns false if there was nothing to open. */
async function openDashboard(year: number): Promise<boolean> {
  const spinner = p.spinner();
  spinner.start("Building your dashboard...");
  try {
    const payload = await buildDashboardPayload(year);
    if (payload.usage.length === 0 && payload.prompts.length === 0) {
      spinner.stop("No Claude Code activity found in your logs.", 1);
      return false;
    }
    const fonts = (await loadFonts()).map((font) => ({ weight: Number(font.weight), data: font.data as ArrayBuffer }));
    const path = await writeDashboard(DASHBOARD_PACKAGE, year, renderDashboardHtml(payload, fonts));
    spinner.stop(`Dashboard ready with ${formatNumber(payload.sessions.length)} sessions`);
    if (await openExternal(path)) {
      p.log.success(`Opened in your browser (saved at ${path})`);
    } else {
      p.log.warn(`Couldn't open your browser. Open this file instead: ${path}`);
    }
    return true;
  } catch (error) {
    spinner.stop("Couldn't build the dashboard", 2);
    p.log.error(String(error));
    return false;
  }
}

main().catch((error) => {
  console.error("Unexpected error:", error);
  process.exit(1);
});
